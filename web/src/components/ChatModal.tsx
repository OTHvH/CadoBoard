import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { ChatConversation, ChatMessage, FolderView, Snapshot } from "@shared/types";
import { ThinkPanel } from "./ThinkTrace";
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

function folderKey(value?: string | null): string {
  return (value ?? "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

function sameFolder(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = folderKey(a);
  const right = folderKey(b);
  return !!left && left === right;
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
  const [thinkOn, setThinkOn] = useState(true);
  const [capAnswer, setCapAnswer] = useState("");
  const [capBusy, setCapBusy] = useState(false);
  const [capError, setCapError] = useState<string | null>(null);
  const [refineBusy, setRefineBusy] = useState(false);
  const [refineNote, setRefineNote] = useState<string | null>(null);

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

  const conversation = conversationId
    ? chats.find((entry) => entry.id === conversationId) ?? null
    : null;
  const messages = conversation?.messages ?? [];
  const savedFolders = snap.folders ?? [];
  const folderViews = useMemo(() => {
    const map = new Map<string, FolderView>();
    for (const folder of savedFolders) map.set(folderKey(folder.path), folder);
    for (const entry of chats) {
      if (!entry.folder) continue;
      const key = folderKey(entry.folder);
      if (!key || map.has(key)) continue;
      map.set(key, {
        path: entry.folder,
        name: folderName(entry.folder),
        fileCount: 0,
        preview: [],
        exists: true,
        addedAt: entry.createdAt,
        lastUsedAt: entry.updatedAt,
      });
    }
    return [...map.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }, [savedFolders, chats]);
  const generalChats = useMemo(
    () => chats.filter((entry) => !entry.folder),
    [chats],
  );
  const projectChats = useMemo(
    () =>
      selectedFolder
        ? chats.filter((entry) => sameFolder(entry.folder, selectedFolder))
        : [],
    [chats, selectedFolder],
  );
  const activeConvId = chatActive?.conversationId ?? null;
  const activeRunFolder = chatActive?.folder ?? null;

  /* Restore the conversation's remembered thinking-mode toggle. */
  useEffect(() => {
    setThinkOn(conversation?.thinking ?? true);
  }, [conversationId, conversation?.thinking]);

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
  const liveSteps = snap.goal?.think?.steps.length ?? 0;
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messageCount, conversationId, runningHere, pendingText, liveSteps]);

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

  /** Open a project folder and show only the chats scoped to it. */
  const openProject = (resolved: string) => {
    const latest = chats
      .filter((entry) => sameFolder(entry.folder, resolved))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    setSelectedFolder(resolved);
    setFolderDraft(resolved);
    setFolderError(null);
    setError(null);
    setConversationId(latest ? latest.id : null);
    if (!latest) setThinkOn(true);
    inputRef.current?.focus();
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
      openProject(resolved);
    } catch {
      setFolderError("server unreachable");
    } finally {
      setFolderBusy(false);
    }
  };

  const leaveFolder = () => {
    setSelectedFolder(null);
    setFolderDraft("");
    setFolderError(null);
    if (conversation?.folder) {
      setConversationId(null);
        setThinkOn(true);
    }
  };

  const newGeneralChat = () => {
    setConversationId(null);
    setSelectedFolder(null);
    setFolderDraft("");
    setFolderError(null);
    setError(null);
    setThinkOn(true);
    inputRef.current?.focus();
  };

  const newProjectChat = () => {
    if (!selectedFolder) return;
    setConversationId(null);
    setFolderDraft(selectedFolder);
    setFolderError(null);
    setError(null);
    setThinkOn(true);
    inputRef.current?.focus();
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
      if (sameFolder(selectedFolder, path)) leaveFolder();
    } catch {
      setFolderError("server unreachable");
    } finally {
      setFolderBusy(false);
    }
  };

  const toggleThink = () => {
    if (locked) return;
    const next = !thinkOn;
    setThinkOn(next);
    if (conversationId) {
      void fetch("/api/chat-mode", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId, thinking: next }),
      }).catch(() => undefined);
    }
  };

  const resolveCapability = async (decision: "allow" | "deny", scope: "once" | "project") => {
    const cap = snap.capability;
    if (!cap || capBusy) return;
    setCapBusy(true);
    setCapError(null);
    try {
      const response = await fetch("/api/capability", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: cap.id,
          decision,
          scope,
          ...(capAnswer.trim() ? { answer: capAnswer.trim() } : {}),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        setCapError(String(data.reason ?? "request could not be resolved"));
      } else {
        setCapAnswer("");
      }
    } catch {
      setCapError("server unreachable");
    } finally {
      setCapBusy(false);
    }
  };

  const refineDraft = async () => {
    const text = draft.trim();
    if (!text || refineBusy || locked) return;
    setRefineBusy(true);
    setRefineNote(null);
    try {
      const response = await fetch("/api/brief", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          ...(selectedFolder ? { folder: selectedFolder } : {}),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        setRefineNote(String(data.reason ?? "could not refine the prompt"));
      } else {
        if (typeof data.brief === "string" && data.brief.trim()) setDraft(data.brief.trim());
        const notes: string[] = [];
        if (Array.isArray(data.questions) && data.questions.length > 0) {
          notes.push(`Questions to answer: ${data.questions.join(" · ")}`);
        }
        if (typeof data.policy === "string" && data.policy.trim()) notes.push(data.policy.trim());
        setRefineNote(notes.length > 0 ? notes.join(" — ") : "Refined into a testable brief — edit it before sending.");
      }
    } catch {
      setRefineNote("server unreachable");
    } finally {
      setRefineBusy(false);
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
          thinking: thinkOn,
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
  const savedFolderKeys = new Set(savedFolders.map((folder) => folderKey(folder.path)));

  /** Open a conversation and follow its project scope (or general list). */
  const openConversation = (entry: ChatConversation) => {
    if (sending || folderBusy) return;
    const nextFolder = entry.folder ?? null;
    setConversationId(entry.id);
    setSelectedFolder(nextFolder);
    setFolderDraft(nextFolder ?? "");
    setFolderError(null);
    setError(null);
  };

  const renderConversation = (entry: ChatConversation) => {
    const last = entry.messages[entry.messages.length - 1];
    const live = entry.id === activeConvId;
    return (
      <button
        key={entry.id}
        type="button"
        disabled={sending || folderBusy}
        className={`chat-conv ${entry.id === conversationId ? "chat-conv-active" : ""}`}
        onClick={() => openConversation(entry)}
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
            {entry.folder ? ` · ${folderName(entry.folder)}` : " · general"}
            {entry.thinking === false ? " · quick" : ""}
          </span>
          {live && <span className="chat-running-tag">● working</span>}
        </div>
      </button>
    );
  };

  return (
    <Modal
      eyebrow="CADO CHAT · PROJECT SCOPED · LOCAL HISTORY"
      title="Board Chat"
      subtitle="Ask one question and the whole motherboard works on it: BIOS splits it up, CPU0 dispatches chips, RAM keeps memory, and CPU0 returns a single clean answer. Thinking mode keeps a visible research → plan → act → critique → refine → retry trace until the criteria pass. Conversations are scoped to project folders or kept in general chats — only on this PC."
      onClose={onClose}
      size="xl"
    >
      <div className="chat-shell">
        <aside className="chat-side">
          <button
            className="btn primary chat-new"
            type="button"
            disabled={sending || folderBusy}
            onClick={newGeneralChat}
            title="Start a new general chat (not tied to a project folder)"
          >
            ＋ NEW GENERAL CHAT
          </button>

          <div className="chat-side-scroll">
            <div className="chat-side-head">
              <span className="eyebrow">PROJECT FOLDERS</span>
              <span className="pane-count">{folderViews.length}</span>
            </div>
            <p className="chat-side-hint">
              Click a project folder to open its chats. Type a folder path on this PC (created if
              missing), then the board builds files inside it.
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
              {folderViews.length === 0 && (
                <div className="empty-small">no project folders yet — type a full path above</div>
              )}
              {folderViews.map((folder) => {
                const active = sameFolder(selectedFolder, folder.path);
                const count = chats.filter((entry) => sameFolder(entry.folder, folder.path)).length;
                const saved = savedFolderKeys.has(folderKey(folder.path));
                return (
                  <div
                    className={`chat-folder-item ${active ? "chat-folder-item-active" : ""}`}
                    key={folder.path}
                  >
                    <button
                      type="button"
                      className="chat-folder-pick"
                      onClick={() => openProject(folder.path)}
                      disabled={sending || folderBusy}
                      title={`${folder.path} — open this project's chats`}
                    >
                      <span className="chat-folder-name">{folder.name}</span>
                      <span className="chat-folder-meta">
                        {count} chat{count === 1 ? "" : "s"} ·{" "}
                        {folder.exists
                          ? `${folder.fileCount} file${folder.fileCount === 1 ? "" : "s"}`
                          : "missing on disk"}
                        {folder.preview.length > 0
                          ? ` · ${folder.preview.slice(0, 3).join(" · ")}`
                          : ""}
                      </span>
                    </button>
                    {saved && (
                      <button
                        type="button"
                        className="chat-folder-remove"
                        onClick={() => void removeFolder(folder.path)}
                        disabled={sending || folderBusy}
                        aria-label={`Remove ${folder.path} from recent folders`}
                        title="Remove from recent folders (files stay on disk)"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {selectedFolder && (
              <div className="chat-project-pane">
                <div className="chat-side-head">
                  <span className="eyebrow">PROJECT CHATS · {folderName(selectedFolder)}</span>
                  <span className="pane-count">{projectChats.length}</span>
                </div>
                <p className="chat-side-hint">
                  Only conversations scoped to this folder. Click one to open it.
                </p>
                <button
                  type="button"
                  className="chat-project-new"
                  onClick={newProjectChat}
                  disabled={sending || folderBusy}
                >
                  ＋ NEW CHAT IN THIS PROJECT
                </button>
                <div className="chat-project-chats">
                  {projectChats.length === 0 && (
                    <div className="empty-small">no chats in this project yet — ask below</div>
                  )}
                  {projectChats.map(renderConversation)}
                </div>
              </div>
            )}
          </div>

          <div className="chat-general">
            <div className="chat-side-head">
              <span className="eyebrow">GENERAL CHATS</span>
              <span className="pane-count">{generalChats.length}</span>
            </div>
            <p className="chat-side-hint">
              Only chats with no project folder. Project chats are listed under their folder.
            </p>
            <div className="chat-history">
              {generalChats.length === 0 && (
                <div className="empty-small">no general chats yet — ask your first question</div>
              )}
              {generalChats.map(renderConversation)}
            </div>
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
              <b>{conversation ? conversation.title : selectedFolder ? `New chat · ${folderName(selectedFolder)}` : "New general chat"}</b>
            </div>
            <div className="chat-thread-tags">
              <span className="tag tag-mint">whole board</span>
              <span className={`tag ${thinkOn ? "tag-mint" : "tag-quiet"}`}>
                {thinkOn ? "thinking mode" : "quick mode"}
              </span>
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
                <h3>{selectedFolder ? "Build something in this project folder" : "Ask the board anything"}</h3>
                {selectedFolder ? (
                  <>
                    <p>
                      The board has scoped <code>list_files</code>, <code>read_file</code> and{" "}
                      <code>write_file</code> tools for this project folder. Chats started here stay
                      under <b>{folderName(selectedFolder)}</b>; general chats stay in the bottom-left
                      list.
                    </p>
                    <div className="chat-empty-folder" title={selectedFolder}>
                      <span className="eyebrow">BUILD TARGET · PROJECT</span>
                      <b>{selectedFolder}</b>
                    </div>
                  </>
                ) : (
                  <p>
                    Your prompt enters as a goal: BIOS breaks it down, CPU0 dispatches at most two
                    units per cycle to the chips, and CPU0 synthesises one clean answer. With{" "}
                    <b>thinking mode</b> on, the board researches, plans, acts, critiques and retries
                    until the criteria pass — every step is kept on the reply. Pick a project folder
                    above to build real files and keep those chats scoped to it.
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
                          project → {folderName(message.folder)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`chat-msg chat-msg-assistant ${
                    message.status === "error" ||
                    message.status === "failed" ||
                    message.status === "unverified" ||
                    message.status === "blocked"
                      ? `chat-msg-${message.status === "error" ? "error" : message.status}`
                      : ""
                  }`}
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
                    {message.think && message.think.steps.length > 0 && (
                      <ThinkPanel
                        think={message.think}
                        open={false}
                        label={message.think.mode === "quick" ? "QUICK RUN TRACE" : "THINKING TRACE"}
                        className="chat-think-trace"
                      />
                    )}
                    <div className="chat-msg-meta">
                      <span className={`pill pill-goal-${message.status ?? "done"}`}>
                        {message.status === "done"
                          ? "verified"
                          : message.status === "unverified"
                            ? "unverified"
                            : message.status === "blocked"
                              ? "blocked"
                              : message.status === "failed" || message.status === "error" || !message.status
                                ? "failed"
                                : "answered"}
                      </span>
                      {message.think && (
                        <span className={`chat-think-tag ${message.think.mode === "quick" ? "chat-think-tag-quick" : ""}`}>
                          {message.think.mode === "quick" ? "quick" : "thinking"}
                        </span>
                      )}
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
                    <div className="chat-pending-sub">
                      {thinkOn
                        ? "thinking mode · research → plan → act → critique → refine → retry until criteria pass"
                        : "quick mode · one pass without critic retries"}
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
                  {thinkNow && thinkNow.steps.length > 0 && (
                    <ThinkPanel
                      think={thinkNow}
                      open
                      label="LIVE THINKING TRACE"
                      className="chat-think-live"
                    />
                  )}
                </div>
              </div>
            )}
          </div>

          {error && <div className="goal-error chat-error">{error}</div>}
          {snap.capability &&
            (!snap.capability.conversationId || snap.capability.conversationId === conversationId) && (
              <div className="cap-card" role="alert">
                <div className="cap-card-head">
                  <span className="eyebrow">
                    NEEDS YOUR PERMISSION · {snap.capability.kind.toUpperCase()}
                  </span>
                  <b>{snap.capability.need}</b>
                </div>
                <p className="cap-card-reason">{snap.capability.reason}</p>
                {snap.capability.detail && (
                  <code className="cap-card-detail">{snap.capability.detail}</code>
                )}
                <input
                  className="cap-card-answer"
                  value={capAnswer}
                  onChange={(event) => setCapAnswer(event.target.value)}
                  placeholder="Optional answer or value — never paste a secret unless you chose to"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={capBusy}
                />
                <div className="cap-card-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={capBusy}
                    onClick={() => void resolveCapability("allow", "once")}
                  >
                    ALLOW ONCE
                  </button>
                  {snap.capability.folder && (
                    <button
                      type="button"
                      className="btn"
                      disabled={capBusy}
                      onClick={() => void resolveCapability("allow", "project")}
                      title="Remember this grant for the project folder"
                    >
                      ALLOW FOR PROJECT
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={capBusy}
                    onClick={() => void resolveCapability("deny", "once")}
                  >
                    DENY
                  </button>
                </div>
                {capError && <div className="chat-folder-error">{capError}</div>}
              </div>
            )}
          {busy && !runningHere && (
            <div className="chat-busy-banner">
              Board busy with another run — this input unlocks when it finishes.
            </div>
          )}

          <div className={`chat-folder-bar ${selectedFolder || runFolder ? "chat-folder-bar-on" : ""}`}>
            <span className="chat-folder-bar-label">PROJECT</span>
            {selectedFolder ? (
              <>
                <b title={selectedFolder}>{folderName(selectedFolder)}</b>
                <span className="chat-folder-bar-path" title={selectedFolder}>
                  {selectedFolder}
                </span>
                <button
                  type="button"
                  className="chat-folder-bar-clear"
                  onClick={leaveFolder}
                  disabled={locked || folderBusy}
                  title="Switch to a general chat (nothing written to disk)"
                >
                  general chat
                </button>
              </>
            ) : (
              <span className="chat-folder-bar-none">
                none selected — general chat, answers without touching disk. Pick a project folder to
                build real files and keep its chats scoped to it.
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
                  : selectedFolder
                    ? `Ask the board to build in ${folderName(selectedFolder)}…  (Enter to send · Shift+Enter for a new line)`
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
            <button
              type="button"
              className="btn chat-refine-btn"
              onClick={() => void refineDraft()}
              disabled={locked || refineBusy || !draft.trim()}
              title="Rewrite the draft into a testable brief (goal, deliverable, acceptance tests) without running the board"
            >
              {refineBusy ? "REFINING…" : "REFINE PROMPT"}
            </button>
            <button
              type="button"
              className={`chat-think-toggle ${thinkOn ? "chat-think-toggle-on" : ""}`}
              onClick={toggleThink}
              disabled={locked}
              aria-pressed={thinkOn}
              title={
                thinkOn
                  ? "Thinking mode is on: research, plan, act, critique, refine and retry until criteria pass. Click for quick mode."
                  : "Quick mode is on: one pass, no critic retries. Click to switch to thinking mode."
              }
            >
              <span className="chat-think-toggle-led" />
              {thinkOn ? "THINKING MODE · ON" : "THINKING MODE · OFF (QUICK)"}
            </button>
            <span className="chat-think-hint">
              {thinkOn
                ? "visible trace persisted on each reply · retries until the critic passes"
                : "single attempt · no research/retry loop"}
            </span>
            <span>{draft.length > 0 ? `${draft.length.toLocaleString()} chars` : ""}</span>
          </div>
          {refineNote && <div className="chat-refine-note">{refineNote}</div>}
        </section>
      </div>
    </Modal>
  );
}
