import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { ChatMessage, Snapshot } from "@shared/types";
import { Modal } from "./Modal";

const SUGGESTIONS = [
  "Explain how this board turns one goal into an answer.",
  "Give me a short, practical 3-step plan for organising my week.",
  "Draft a concise, friendly note to my team about a small delay.",
];

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function whenOf(at: number): string {
  const date = new Date(at);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return timeOf(at);
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Render plain text with fenced code blocks; everything stays escaped text. */
function MessageBody({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: { kind: "text" | "code"; value: string }[] = [];
    const pattern = /```[^\n`]*\n?([\s\S]*?)```/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      if (match.index > last) out.push({ kind: "text", value: text.slice(last, match.index) });
      out.push({ kind: "code", value: match[1].replace(/\n$/, "") });
      last = match.index + match[0].length;
    }
    if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
    if (out.length === 0) out.push({ kind: "text", value: text });
    return out;
  }, [text]);

  return (
    <div className="chat-text">
      {blocks.map((block, index) =>
        block.kind === "code" ? (
          <pre className="chat-code" key={index}>
            <code>{block.value}</code>
          </pre>
        ) : (
          block.value
            .split(/\n{2,}/)
            .map((paragraph, line) =>
              paragraph.trim() ? <p key={`${index}-${line}`}>{paragraph}</p> : null,
            )
        ),
      )}
    </div>
  );
}

export function ChatModal({
  snap,
  busy,
  onClose,
  onOpenArchive,
}: {
  snap: Snapshot;
  busy: boolean;
  onClose: () => void;
  onOpenArchive: () => void;
}) {
  const { chats, chatActive } = snap;

  const [conversationId, setConversationId] = useState<string | null>(
    () => chatActive?.conversationId ?? chats[0]?.id ?? null,
  );
  const [draft, setDraft] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [pendingNew, setPendingNew] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [pendingSince, setPendingSince] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const conversation = conversationId
    ? chats.find((entry) => entry.id === conversationId) ?? null
    : null;
  const messages = conversation?.messages ?? [];
  const activeConvId = chatActive?.conversationId ?? null;
  const sending = pendingNew || pendingId !== null;
  const runningHere =
    (pendingNew && !conversationId) ||
    (!!conversationId &&
      (pendingId === conversationId || activeConvId === conversationId));
  const locked = busy || sending;

  /* A prompt sent from "new chat" adopts the conversation id as soon as the board starts. */
  useEffect(() => {
    if (!pendingNew) return;
    if (chatActive?.conversationId) {
      setConversationId(chatActive.conversationId);
      setPendingId(chatActive.conversationId);
      setPendingNew(false);
    }
  }, [pendingNew, chatActive]);

  /* Live elapsed clock while the board is working. */
  useEffect(() => {
    if (!runningHere && !sending) return;
    setNowTs(Date.now());
    const timer = window.setInterval(() => setNowTs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [runningHere, sending]);

  /* Keep the thread pinned to the newest message. */
  const messageCount = messages.length;
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messageCount, conversationId, runningHere, pendingText]);

  /* Auto-grow the composer. */
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(150, Math.max(38, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [conversationId]);

  const copy = async (message: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopiedId(message.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === message.id ? null : current));
      }, 1500);
    } catch {
      /* clipboard unavailable — nothing to do */
    }
  };

  const ask = async () => {
    const text = draft.trim();
    if (!text || locked || sending) return;
    setError(null);
    setDraft("");
    setPendingText(text);
    setPendingSince(Date.now());
    const targetId = conversationId;
    if (targetId) setPendingId(targetId);
    else setPendingNew(true);

    let accepted = false;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: targetId ?? undefined, message: text }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        setError(String(data.reason ?? "chat request rejected"));
        setDraft((current) => (current.trim() ? current : text));
        return;
      }
      accepted = true;
      const id = String(data.conversation?.id ?? targetId ?? "");
      if (id) setConversationId(id);
    } catch {
      setError("server unreachable");
      setDraft((current) => (current.trim() ? current : text));
    } finally {
      if (accepted) {
        /* Let the final WebSocket chat + busy events land before dropping the spinner. */
        window.setTimeout(() => {
          setPendingNew(false);
          setPendingId(null);
          setPendingText(null);
          setPendingSince(null);
        }, 160);
      } else {
        setPendingNew(false);
        setPendingId(null);
        setPendingText(null);
        setPendingSince(null);
      }
    }
  };

  const pendingUserShown =
    pendingText !== null &&
    pendingSince !== null &&
    messages.some(
      (message) =>
        message.role === "user" &&
        message.text === pendingText &&
        message.at >= pendingSince - 5000,
    );
  const optimisticUser = runningHere && pendingText && !pendingUserShown ? pendingText : null;
  const replyArrived =
    pendingSince !== null &&
    messages.some(
      (message) => message.role === "assistant" && message.at >= pendingSince - 5000,
    );
  const showPending = runningHere && !replyArrived;
  const lastMessage = messages[messages.length - 1];
  const showEmpty = messages.length === 0 && !optimisticUser && !showPending;

  const startedAt = chatActive?.startedAt ?? pendingSince ?? nowTs;
  const elapsed = runningHere ? Math.max(0, (nowTs - startedAt) / 1000) : 0;
  const workingAgents = snap.agents
    .filter((agent) => agent.state === "busy")
    .map((agent) => agent.name);
  const phase = snap.goal?.status === "planning" ? "BIOS is decomposing your prompt" : "whole board working";

  return (
    <Modal
      eyebrow="CADO CHAT · LOCAL HISTORY"
      title="Board Chat"
      subtitle="Ask one question and the whole motherboard works on it: BIOS splits it up, CPU0 dispatches chips, RAM keeps memory, and CPU0 returns a single clean answer. Every conversation is remembered on this PC."
      onClose={onClose}
      size="xl"
    >
      <div className="chat-shell">
        <aside className="chat-side">
          <button
            className="btn primary chat-new"
            type="button"
            onClick={() => {
              setConversationId(null);
              setError(null);
              inputRef.current?.focus();
            }}
          >
            ＋ NEW CHAT
          </button>

          <div className="chat-side-head">
            <span className="eyebrow">HISTORY</span>
            <span className="pane-count">{chats.length}</span>
          </div>
          <p className="chat-side-hint">
            Stored locally and replayed on boot. Click any conversation to reopen it.
          </p>

          <div className="chat-history">
            {chats.length === 0 && (
              <div className="empty-small">no conversations yet — ask your first question</div>
            )}
            {chats.map((entry) => {
              const last = entry.messages[entry.messages.length - 1];
              const live = entry.id === activeConvId;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`chat-conv ${entry.id === conversationId ? "chat-conv-active" : ""}`}
                  onClick={() => {
                    setConversationId(entry.id);
                    setError(null);
                  }}
                >
                  <div className="chat-conv-top">
                    <span className="chat-conv-title">{entry.title}</span>
                    <span className="chat-conv-time">{whenOf(entry.updatedAt)}</span>
                  </div>
                  <div className="chat-conv-preview">
                    {last ? `${last.role === "user" ? "You" : "Board"}: ${last.text}` : "empty"}
                  </div>
                  <div className="chat-conv-meta">
                    <span>
                      {entry.messages.length} message{entry.messages.length === 1 ? "" : "s"}
                    </span>
                    {live && <span className="chat-running-tag">● working</span>}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="chat-side-foot">
            <span className="dot on" />
            local · archive/chats.jsonl
          </div>
        </aside>

        <section className="chat-thread">
          <header className="chat-thread-head">
            <div className="chat-thread-title">
              <span className="eyebrow">CONVERSATION</span>
              <b>{conversation ? conversation.title : "New conversation"}</b>
            </div>
            <div className="chat-thread-tags">
              <span className="tag tag-mint">whole board</span>
              <span className="tag">{snap.modelLabel}</span>
              {conversation && <span className="tag">{conversation.id}</span>}
            </div>
          </header>

          <div className="chat-messages" ref={listRef}>
            {showEmpty && (
              <div className="chat-empty">
                <div className="chat-empty-mark">CADO CHAT</div>
                <h3>Ask the board anything</h3>
                <p>
                  Your prompt enters as a goal: BIOS breaks it down, CPU0 dispatches at most two
                  units per cycle to the chips, and CPU0 synthesises one clean answer. Follow-ups
                  hand the conversation so far to BIOS as context.
                </p>
                <div className="chat-suggest">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="chat-suggest-btn"
                      onClick={() => {
                        setDraft(suggestion);
                        inputRef.current?.focus();
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
                <p className="chat-empty-foot">
                  History lives only on this PC in <code>archive/chats.jsonl</code> and survives
                  restarts.
                </p>
              </div>
            )}

            {messages.map((message) =>
              message.role === "user" ? (
                <div className="chat-msg chat-msg-user" key={message.id}>
                  <div className="chat-avatar chat-avatar-user">YOU</div>
                  <div className="chat-bubble-wrap">
                    <div className="chat-bubble chat-bubble-user">
                      <MessageBody text={message.text} />
                    </div>
                    <div className="chat-msg-meta">
                      <span>{timeOf(message.at)}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`chat-msg chat-msg-assistant ${message.status === "error" ? "chat-msg-error" : ""}`}
                  key={message.id}
                >
                  <div className="chat-avatar">BOARD</div>
                  <div className="chat-bubble-wrap">
                    <div className="chat-bubble">
                      <MessageBody text={message.text} />
                    </div>
                    <div className="chat-msg-meta">
                      <span
                        className={`pill pill-goal-${message.status === "error" ? "error" : "done"}`}
                      >
                        {message.status === "error" ? "failed" : "answered"}
                      </span>
                      {message.cycles ? <span>cycle {message.cycles}/4</span> : null}
                      {typeof message.tokens === "number" ? (
                        <span>{message.tokens.toLocaleString()} tok</span>
                      ) : null}
                      {typeof message.elapsedMs === "number" ? (
                        <span>{(message.elapsedMs / 1000).toFixed(1)}s</span>
                      ) : null}
                      <span>{timeOf(message.at)}</span>
                      <button
                        type="button"
                        className="chat-copy"
                        onClick={() => void copy(message)}
                      >
                        {copiedId === message.id ? "copied" : "copy"}
                      </button>
                      {message.goalId && (
                        <button type="button" className="chat-copy" onClick={onOpenArchive}>
                          open run ↗
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ),
            )}

            {optimisticUser && (
              <div className="chat-msg chat-msg-user chat-msg-optimistic">
                <div className="chat-avatar chat-avatar-user">YOU</div>
                <div className="chat-bubble-wrap">
                  <div className="chat-bubble chat-bubble-user">
                    <MessageBody text={optimisticUser} />
                  </div>
                </div>
              </div>
            )}

            {showPending && (
              <div className="chat-msg chat-msg-assistant">
                <div className="chat-avatar">BOARD</div>
                <div className="chat-bubble-wrap">
                  <div className="chat-bubble chat-bubble-pending">
                    <div className="chat-thinking">
                      <span className="chat-dots">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span>
                        {phase}
                        {snap.goal && snap.goal.status !== "planning"
                          ? ` · cycle ${Math.max(1, snap.goal.round)}/4`
                          : ""}
                        {workingAgents.length > 0 ? ` · ${workingAgents.join(", ")} active` : ""}
                      </span>
                      <b className="chat-elapsed">{elapsed.toFixed(1)}s</b>
                    </div>
                    <div className="chat-pending-sub">
                      {lastMessage?.role === "user"
                        ? "BIOS → CPU0 → chips → synthesis · answer lands here"
                        : "waking the board…"}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {error && <div className="goal-error chat-error">{error}</div>}
          {busy && !runningHere && (
            <div className="chat-busy-banner">
              Board busy with another run — this input unlocks when it finishes.
            </div>
          )}

          <form
            className="chat-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void ask();
            }}
          >
            <textarea
              ref={inputRef}
              className="chat-input"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void ask();
                }
              }}
              rows={1}
              placeholder={
                locked
                  ? "Board is busy — wait for the current run to finish…"
                  : "Ask the board anything…  (Enter to send · Shift+Enter for a new line)"
              }
              disabled={locked}
              spellCheck={false}
              aria-label="Chat message"
            />
            <button
              className="btn primary chat-send"
              type="submit"
              disabled={locked || !draft.trim()}
            >
              {runningHere ? "…" : "SEND"}
            </button>
          </form>
          <div className="chat-composer-foot">
            <span>
              Every prompt runs through the full board — BIOS → CPU0 → chips → synthesis.
            </span>
            <span>{draft.length > 0 ? `${draft.length.toLocaleString()} chars` : ""}</span>
          </div>
        </section>
      </div>
    </Modal>
  );
}
