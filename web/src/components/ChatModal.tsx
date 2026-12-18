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

const BUILD_SUGGESTIONS = [
  "Build a playable brick-breaker game I can open in a browser.",
  "Build a clean local to-do app that saves tasks in the browser.",
  "Build a responsive landing page for a small coffee shop.",
];

function folderName(path: string): string {
  const parts = path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function sameFolder(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && a === b;
}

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

  const initialConversation = conversationId
    ? chats.find((entry) => entry.id === conversationId) ?? null
    : null;
  const initialFolder = chatActive?.folder ?? initialConversation?.folder ?? null;
  const [folderDraft, setFolderDraft] = useState(initialFolder ?? "");
  const [selectedFolder, setSelectedFolder] = useState<string | null>(initialFolder);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSyncedConversation = useRef<string | null>(conversationId);

  const conversation = conversationId
    ? chats.find((entry) => entry.id === conversationId) ?? null
    : null;
  const messages = conversation?.messages ?? [];
  const folders = snap.folders ?? [];
  const activeConvId = chatActive?.conversationId ?? null;
  const activeRunFolder = chatActive?.folder ?? null;
  const convFolder = conversation?.folder ?? null;

  /* Follow the selected conversation's remembered build folder. */
  useEffect(() => {
    if (conversationId === lastSyncedConversation.current) return;
    lastSyncedConversation.current = conversationId;
    const next =
      convFolder ?? (conversationId && conversationId === activeConvId ? activeRunFolder : null);
    setSelectedFolder(next);
    setFolderDraft(next ?? "");
    setFolderError(null);
  }, [conversationId, convFolder, activeConvId, activeRunFolder]);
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

  const selectFolder = async (rawPath: string) => {
    const path = rawPath.trim();
    if (!path || folderBusy) return;
    setFolderBusy(true);
    setFolderError(null);
    try {
      const response = await fetch("/api/folder", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        setFolderError(String(data.reason ?? "folder rejected"));
        return;
      }
      const resolved = String(data.folder?.path ?? path);
      setSelectedFolder(resolved);
      setFolderDraft(resolved);
    } catch {
      setFolderError("server unreachable");
    } finally {
      setFolderBusy(false);
    }
  };

  const clearFolder = () => {
    setSelectedFolder(null);
    setFolderDraft("");
    setFolderError(null);
  };

  const removeFolder = async (path: string) => {
    setFolderBusy(true);
    try {
      const response = await fetch("/api/folder", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setFolderError(String(data.reason ?? "could not remove folder"));
        return;
      }
      if (sameFolder(selectedFolder, path)) clearFolder();
    } catch {
      setFolderError("server unreachable");
    } finally {
      setFolderBusy(false);
    }
  };

  const ask = async () => {
    const text = draft.trim();
    if (!text || locked || folderBusy) return;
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
        body: JSON.stringify({
          conversationId: targetId ?? undefined,
          message: text,
          folder: selectedFolder ?? "",
        }),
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
  const runFolder = runningHere ? activeRunFolder ?? selectedFolder : null;
  const shownFolder = selectedFolder ?? runFolder;
  const phase = snap.goal?.status === "planning"
    ? "BIOS is decomposing your prompt"
    : runFolder
      ? "whole board building files"
      : "whole board working";
  const thinkNow = snap.goal?.think;
  const thinkStep = thinkNow && thinkNow.steps.length > 0 ? thinkNow.steps[thinkNow.steps.length - 1] : null;
  const thinkLabel = thinkNow && thinkNow.attempts > 0
    ? `attempt ${thinkNow.attempts}/${thinkNow.maxAttempts} · critic ${thinkNow.score}/100${thinkStep ? ` · ${thinkStep.title}` : ""}`
    : "";
  const suggestions = selectedFolder ? BUILD_SUGGESTIONS : SUGGESTIONS;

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
            disabled={sending || folderBusy}
            onClick={() => {
              setConversationId(null);
              lastSyncedConversation.current = null;
              setSelectedFolder(null);
              setFolderDraft("");
              setFolderError(null);
              setError(null);
              inputRef.current?.focus();
            }}
          >
            ＋ NEW CHAT
          </button>

          <div className="chat-side-head">
            <span className="eyebrow">FOLDERS</span>
            <span className="pane-count">{folders.length}</span>
          </div>
          <p className="chat-side-hint">
            Type a folder path on this PC (or pick a recent one), then ask the board to build
            in it. Created if missing.
          </p>
          <form
            className="chat-folder-form"
            onSubmit={(event) => {
              event.preventDefault();
              void selectFolder(folderDraft);
            }}
          >
            <input
              className="chat-folder-input"
              value={folderDraft}
              onChange={(event) => setFolderDraft(event.target.value)}
              placeholder="C:\Users\you\Projects\my-game"
              spellCheck={false}
              autoComplete="off"
              disabled={locked || folderBusy}
              aria-label="Build folder path"
            />
            <button
              className="btn primary chat-folder-use"
              type="submit"
              disabled={locked || folderBusy || !folderDraft.trim()}
            >
              {folderBusy ? "…" : "USE"}
            </button>
          </form>
          {folderError && <div className="chat-folder-error">{folderError}</div>}

          <div className="chat-folder-list">
            {folders.length === 0 && (
              <div className="empty-small">no folders yet — type a full path above</div>
            )}
            {folders.map((folder) => {
              const active = sameFolder(selectedFolder, folder.path);
              return (
                <div
                  className={`chat-folder-item ${active ? "chat-folder-item-active" : ""}`}
                  key={folder.path}
                >
                  <button
                    type="button"
                    className="chat-folder-pick"
                    onClick={() => void selectFolder(folder.path)}
                    disabled={locked || folderBusy}
                    title={folder.path}
                  >
                    <span className="chat-folder-name">{folder.name}</span>
                    <span className="chat-folder-meta">
                      {folder.exists
                        ? `${folder.fileCount} file${folder.fileCount === 1 ? "" : "s"}`
                        : "missing on disk"}
                      {folder.preview.length > 0
                        ? ` · ${folder.preview.slice(0, 3).join(" · ")}`
                        : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="chat-folder-remove"
                    onClick={() => void removeFolder(folder.path)}
                    disabled={locked || folderBusy}
                    aria-label={`Remove ${folder.path} from recent folders`}
                    title="Remove from recent folders (files stay on disk)"
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>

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
                  disabled={sending || folderBusy}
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
                      {entry.folder ? ` · ${folderName(entry.folder)}` : ""}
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
              {shownFolder && (
                <span className="tag chat-folder-tag" title={shownFolder}>
                  build · {folderName(shownFolder)}
                </span>
              )}
              <span className="tag">{snap.modelLabel}</span>
              {conversation && <span className="tag">{conversation.id}</span>}
            </div>
          </header>

          <div className="chat-messages" ref={listRef}>
            {showEmpty && (
              <div className="chat-empty">
                <div className="chat-empty-mark">CADO CHAT</div>
                <h3>{selectedFolder ? "Build something in this folder" : "Ask the board anything"}</h3>
                {selectedFolder ? (
                  <>
                    <p>
                      The board has scoped <code>list_files</code>, <code>read_file</code> and{" "}
                      <code>write_file</code> tools for this folder. Ask for a game, app or page
                      and CPU0 dispatches chips that write real files here.
                    </p>
                    <div className="chat-empty-folder" title={selectedFolder}>
                      <span className="eyebrow">BUILD TARGET</span>
                      <b>{selectedFolder}</b>
                    </div>
                  </>
                ) : (
                  <p>
                    Your prompt enters as a goal: BIOS breaks it down, CPU0 dispatches at most two
                    units per cycle to the chips, and CPU0 synthesises one clean answer. Follow-ups
                    hand the conversation so far to BIOS as context. Pick a folder under{" "}
                    <b>Folders</b> to have the board build real files.
                  </p>
                )}
                <div className="chat-suggest">
                  {suggestions.map((suggestion) => (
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
                      {message.folder && (
                        <span className="chat-msg-folder" title={message.folder}>
                          build → {folderName(message.folder)}
                        </span>
                      )}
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
                    {message.files && message.files.length > 0 && (
                      <div className="chat-files">
                        <div className="chat-files-head">
                          <span className="dot on" />
                          wrote {message.files.length} file{message.files.length === 1 ? "" : "s"}
                          {message.folder ? (
                            <span className="chat-files-dir" title={message.folder}>
                              in {message.folder}
                            </span>
                          ) : null}
                        </div>
                        <div className="chat-file-list">
                          {message.files.map((file) => (
                            <span className="chat-file" key={file} title={`${message.folder ?? ""}${message.folder ? "\\" : ""}${file}`}>
                              <i>FILE</i>
                              {file}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="chat-msg-meta">
                      <span
                        className={`pill pill-goal-${message.status === "error" ? "error" : "done"}`}
                      >
                        {message.status === "error" ? "failed" : "answered"}
                      </span>
                      {message.cycles ? <span>attempts {message.cycles}</span> : null}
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
                        {thinkNow && thinkNow.attempts > 0
                          ? ` · attempt ${thinkNow.attempts}/${thinkNow.maxAttempts}`
                          : ""}
                        {workingAgents.length > 0 ? ` · ${workingAgents.join(", ")} active` : ""}
                      </span>
                      <b className="chat-elapsed">{elapsed.toFixed(1)}s</b>
                    </div>
                    {thinkLabel && <div className="chat-pending-sub">{thinkLabel}</div>}
                    <div className="chat-pending-sub">
                      {lastMessage?.role === "user"
                        ? runFolder
                          ? `BIOS → CPU0 → chips write_file → synthesis · files land in ${folderName(runFolder)}`
                          : "BIOS → CPU0 → chips → synthesis · answer lands here"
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

          <div className={`chat-folder-bar ${selectedFolder || runFolder ? "chat-folder-bar-on" : ""}`}>
            <span className="chat-folder-bar-label">FOLDER</span>
            {selectedFolder ? (
              <>
                <b title={selectedFolder}>{folderName(selectedFolder)}</b>
                <span className="chat-folder-bar-path" title={selectedFolder}>
                  {selectedFolder}
                </span>
                <button
                  type="button"
                  className="chat-folder-bar-clear"
                  onClick={clearFolder}
                  disabled={locked || folderBusy}
                  title="Clear the build folder (chat only, nothing written to disk)"
                >
                  chat only
                </button>
              </>
            ) : (
              <span className="chat-folder-bar-none">
                none selected — chat answers without touching disk. Pick one under Folders to
                build real files.
              </span>
            )}
          </div>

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
              disabled={locked || folderBusy || !draft.trim()}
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
