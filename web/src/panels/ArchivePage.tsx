import { useEffect, useState } from "react";
import type {
  AgentView,
  ArchiveEntry,
  ArchiveQuery,
  ArchiveView,
  BoardView,
  GoalView,
  LogEntry,
  Packet,
  SubagentCall,
} from "@shared/types";
import { formatBytes } from "../board/layout";

interface RunItem {
  id: string;
  goal: GoalView;
  updatedAt: number;
  start: number;
  end?: number;
}

const TYPE_FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "ALL" },
  { id: "goal", label: "RUNS" },
  { id: "log", label: "LOGS" },
  { id: "packet", label: "PACKETS" },
  { id: "subagent", label: "SUBAGENTS" },
  { id: "chat", label: "CHATS" },
  { id: "cache", label: "CACHE" },
  { id: "agent", label: "AGENTS" },
  { id: "board", label: "BOARD" },
];

function formatTime(at: number): string {
  const date = new Date(at);
  return date.toLocaleTimeString([], { hour12: false });
}

function formatDateTime(at: number): string {
  const date = new Date(at);
  return `${date.toLocaleDateString([], { month: "short", day: "2-digit" })} ${date.toLocaleTimeString([], { hour12: false })}`;
}

function summarize(entry: ArchiveEntry): { title: string; detail: string } {
  const data = entry.data as any;
  switch (entry.type) {
    case "log": {
      const log = data as LogEntry;
      return {
        title: `${String(log.level).toUpperCase()}${log.agent ? ` · ${log.agent}` : ""}`,
        detail: log.text,
      };
    }
    case "goal": {
      const goal = data as GoalView;
      return {
        title: `GOAL ${String(goal.status).toUpperCase()}${goal.id ? ` · ${goal.id}` : ""}`,
        detail: [goal.text, goal.result, goal.error].filter(Boolean).join(" → "),
      };
    }
    case "packet": {
      const packet = data as Packet;
      return {
        title: `${packet.src} → ${packet.dst} · ${packet.kind}`,
        detail: `${packet.label}${packet.tokens ? ` · ${packet.tokens} tok` : ""} · ${packet.latencyMs} ms`,
      };
    }
    case "subagent": {
      const call = data as SubagentCall;
      return {
        title: `SUB:${String(call.worker).toUpperCase()} · ${call.workerName}${call.ok ? "" : " · FAILED"}`,
        detail: `${call.model}${call.actualModel && call.actualModel !== call.model ? ` → ${call.actualModel}` : ""} · ${call.tokens} tok · ${call.ms} ms · by ${call.by} — ${call.task} → ${call.answer ?? call.error ?? ""}`,
      };
    }
    case "chat": {
      const message = data?.message;
      const role = message?.role === "user" ? "OPERATOR" : "BOARD";
      return {
        title: `CHAT · ${role} · ${String(data?.title ?? data?.conversationId ?? "")}`,
        detail: `${String(message?.text ?? "").replace(/\s+/g, " ").slice(0, 240)}${
          message?.status === "error"
            ? " (failed)"
            : typeof message?.elapsedMs === "number"
              ? ` · ${(message.elapsedMs / 1000).toFixed(1)}s · ${message.tokens ?? 0} tok`
              : ""
        }`,
      };
    }
    case "cache": {
      const keys = Array.isArray(data?.cache)
        ? data.cache.map((item: any) => item.key).join(", ")
        : "";
      return {
        title: `CACHE SNAPSHOT · ${data?.total ?? data?.cache?.length ?? 0} entries`,
        detail: keys,
      };
    }
    case "agent": {
      const agent = data as AgentView;
      return {
        title: `${agent.id} · ${agent.state}`,
        detail: agent.task || agent.last || agent.role || "",
      };
    }
    case "board": {
      const board = data as BoardView;
      return {
        title: `BOARD v${board.version} · free: ${board.freeSlots?.join(", ") || "none"}`,
        detail: `${board.peripherals?.length ?? 0} peripherals · ${board.snapshots?.length ?? 0} snapshots`,
      };
    }
    default:
      return { title: entry.type.toUpperCase(), detail: JSON.stringify(data).slice(0, 220) };
  }
}

function RunCard({
  run,
  active,
  onSelect,
}: {
  run: RunItem;
  active: boolean;
  onSelect: () => void;
}) {
  const { goal } = run;
  return (
    <button
      type="button"
      className={`run-card ${active ? "run-card-active" : ""}`}
      onClick={onSelect}
    >
      <div className="row-between">
        <span className={`pill pill-goal-${goal.status}`}>{goal.status}</span>
        <span className="run-time">{formatDateTime(goal.startedAt ?? run.updatedAt)}</span>
      </div>
      <div className="run-text">{goal.text}</div>
      {goal.result && <div className="run-result">{goal.result}</div>}
      {goal.error && <div className="run-error">{goal.error}</div>}
      <div className="run-meta">
        {goal.round > 0 && <span>cycle {goal.round}/4</span>}
        <span>{goal.id}</span>
      </div>
    </button>
  );
}

export function ArchivePage({
  archive,
  onBack,
}: {
  archive: ArchiveView;
  onBack: () => void;
}) {
  const [stats, setStats] = useState<ArchiveQuery["stats"] | null>(null);
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [matched, setMatched] = useState(0);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [type, setType] = useState("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [activeRun, setActiveRun] = useState<RunItem | null>(null);
  const [limit, setLimit] = useState(300);
  const [manualRefresh, setManualRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setLimit(300);
  }, [type, query, activeRun?.id]);

  /* Runs list — newest first, one entry per goal id. */
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const response = await fetch("/api/archive?type=goal&limit=200");
        if (!response.ok) return;
        const data = (await response.json()) as ArchiveQuery;
        if (cancelled) return;
        const seen = new Map<string, RunItem>();
        for (const entry of data.entries) {
          const goal = entry.data as GoalView;
          if (!goal?.id || seen.has(goal.id)) continue;
          const terminal = goal.status === "done" || goal.status === "error";
          seen.set(goal.id, {
            id: goal.id,
            goal,
            updatedAt: entry.at,
            start: goal.startedAt,
            end: terminal ? entry.at + 250 : undefined,
          });
        }
        const ordered = [...seen.values()].sort((a, b) => b.start - a.start);
        setRuns(ordered);
      } catch {
        /* runs pane stays as-is */
      }
    };
    const timer = window.setTimeout(refresh, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [archive.total, manualRefresh]);

  /* Filtered entries. */
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("limit", String(limit));
        if (type !== "all") params.set("type", type);
        if (query) params.set("q", query);
        if (activeRun) {
          params.set("from", String(activeRun.start));
          if (activeRun.end !== undefined) params.set("to", String(activeRun.end));
        }
        const response = await fetch(`/api/archive?${params.toString()}`);
        if (!response.ok) throw new Error(`archive request failed (${response.status})`);
        const data = (await response.json()) as ArchiveQuery;
        if (cancelled) return;
        setStats(data.stats);
        setEntries(data.entries);
        setMatched(data.matched);
        setError(null);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [type, query, activeRun, limit, archive.total, manualRefresh]);

  const byType = stats?.byType ?? {};
  const live = stats ?? archive;

  const typeCount = (id: string): number => {
    if (id === "all") return Object.values(byType).reduce((sum, count) => sum + count, 0);
    return byType[id] ?? 0;
  };

  const selectRun = (run: RunItem) => {
    if (activeRun?.id === run.id) {
      setActiveRun(null);
      return;
    }
    setActiveRun(run);
    setType("all");
    setExpanded(null);
  };

  return (
    <div className="archive-page">
      <header className="archive-top">
        <button className="btn" type="button" onClick={onBack}>
          ← BACK TO BOARD
        </button>
        <div className="archive-brand">
          <div className="archive-kicker">PCIE-1 · NVMe STORAGE CARD · APPEND-ONLY LOCAL ARCHIVE</div>
          <h1>CADO ARCHIVE</h1>
          <p>
            Everything the simulation does on this PC — goals, every bus packet, agent turns, subagent
            calls, cache snapshots and board changes — persisted locally in <code>{archive.path}</code>.
          </p>
        </div>
        <button
          className="btn ghost"
          type="button"
          onClick={() => setManualRefresh((value) => value + 1)}
        >
          ↻ REFRESH
        </button>
      </header>

      <section className="archive-stats">
        <div className="stat-card stat-card-hero">
          <span className="eyebrow">PERSISTED ENTRIES</span>
          <b>{live.total.toLocaleString()}</b>
          <span className="stat-sub">all-time on this PC</span>
        </div>
        <div className="stat-card">
          <span className="eyebrow">ON DISK</span>
          <b>{formatBytes(archive.bytes)}</b>
          <span className="stat-sub">{archive.path}</span>
        </div>
        <div className="stat-card">
          <span className="eyebrow">LAST WRITE</span>
          <b>{archive.lastAt ? formatTime(archive.lastAt) : "—"}</b>
          <span className="stat-sub">{archive.lastAt ? formatDateTime(archive.lastAt) : "no events yet"}</span>
        </div>
        <div className="stat-card">
          <span className="eyebrow">IN-MEMORY TAIL</span>
          <b>{Math.min(stats?.total ?? 0, 6000).toLocaleString()}</b>
          <span className="stat-sub">
            loaded {stats ? formatTime(stats.startedAt) : "—"}
            {stats?.firstAt ? ` · first ${formatDateTime(stats.firstAt)}` : ""}
          </span>
        </div>
        <div className="stat-card stat-card-types">
          <span className="eyebrow">BY TYPE</span>
          <div className="stat-types">
            {TYPE_FILTERS.filter((item) => item.id !== "all").map((item) => (
              <span key={item.id} className={`type-chip type-chip-${item.id}`}>
                {item.label} <b>{byType[item.id] ?? 0}</b>
              </span>
            ))}
          </div>
        </div>
      </section>

      <div className="archive-layout">
        <aside className="runs-pane">
          <div className="pane-head">
            <span className="eyebrow">GOAL RUNS</span>
            <span className="pane-count">{runs.length}</span>
          </div>
          <p className="pane-hint">
            Click a run to isolate every log, packet and subagent call recorded between its start and finish.
          </p>
          {runs.length === 0 && (
            <div className="empty-small">no runs archived yet — give the board a goal</div>
          )}
          <div className="run-list">
            {runs.map((run) => (
              <RunCard
                key={run.id}
                run={run}
                active={activeRun?.id === run.id}
                onSelect={() => selectRun(run)}
              />
            ))}
          </div>
        </aside>

        <section className="entries-pane">
          <div className="archive-toolbar">
            <div className="filter-chips">
              {TYPE_FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`filter-chip ${type === item.id ? "filter-chip-active" : ""}`}
                  onClick={() => setType(item.id)}
                >
                  {item.label}
                  <span>{typeCount(item.id)}</span>
                </button>
              ))}
            </div>
            <div className="archive-search">
              <input
                className="ask-input"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search archived payloads… (goal text, model, packet label, answer)"
                spellCheck={false}
                aria-label="Search archive"
              />
            </div>
          </div>

          {activeRun && (
            <div className="run-banner">
              <span>
                Showing run <b>{activeRun.id}</b> · {activeRun.goal.text.slice(0, 90)}
              </span>
              <button className="btn tiny" type="button" onClick={() => setActiveRun(null)}>
                CLEAR RUN FILTER
              </button>
            </div>
          )}

          <div className="entries-head">
            <span>
              {loading ? "loading…" : `${entries.length.toLocaleString()} shown of ${matched.toLocaleString()} matching`}
              {query ? ` · search “${query}”` : ""}
              {type !== "all" ? ` · type ${type}` : ""}
              {activeRun ? ` · run ${activeRun.id}` : ""}
            </span>
            <span className="dim">newest first · session tail up to 6,000 entries</span>
          </div>

          {error && <div className="goal-error">{error}</div>}

          <div className="entries-list">
            {entries.length === 0 && !loading && (
              <div className="empty-small">no stored entries match this filter yet</div>
            )}
            {entries.map((entry) => {
              const summary = summarize(entry);
              const open = expanded === entry.seq;
              return (
                <div
                  key={`${entry.seq}-${entry.at}`}
                  className={`archive-entry archive-entry-${entry.type} ${open ? "archive-entry-open" : ""}`}
                >
                  <button
                    type="button"
                    className="entry-main"
                    onClick={() => setExpanded(open ? null : entry.seq)}
                  >
                    <span className="entry-seq">#{entry.seq}</span>
                    <span className="entry-time">{formatTime(entry.at)}</span>
                    <span className={`type-badge type-badge-${entry.type}`}>{entry.type}</span>
                    <span className="entry-summary">
                      <b>{summary.title}</b>
                      <span>{summary.detail}</span>
                    </span>
                    <span className="entry-caret">{open ? "▾" : "▸"}</span>
                  </button>
                  {open && (
                    <pre className="entry-json">{JSON.stringify(entry.data, null, 2)}</pre>
                  )}
                </div>
              );
            })}
          </div>

          {entries.length < matched && (
            <button
              className="btn load-more"
              type="button"
              onClick={() => setLimit((value) => value + 300)}
            >
              LOAD MORE ({matched - entries.length} older)
            </button>
          )}
        </section>
      </div>
    </div>
  );
}
