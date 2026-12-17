import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Board } from "./board/Board";
import { PacketLayer } from "./board/Packets";
import { buildGeometry } from "./board/layout";
import { PsuMeter } from "./components/PsuMeter";
import { useBoard } from "./lib/useBoard";
import { BoardPanel } from "./panels/BoardPanel";
import { ConsolePanel } from "./panels/Console";
import { Inspector, type AskEntry } from "./panels/Inspector";

type Tab = "inspector" | "console" | "board";

export default function App() {
  const { snap, packets, connected } = useBoard();
  const [selected, setSelected] = useState("cpu");
  const [tab, setTab] = useState<Tab>("inspector");
  const [goalText, setGoalText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [threads, setThreads] = useState<Record<string, AskEntry[]>>({});

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const board = snap?.board;
  const geometry = useMemo(() => (board ? buildGeometry(board) : {}), [board]);

  const post = useCallback(async (path: string, body?: unknown): Promise<boolean> => {
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotice(String(data.reason ?? "request rejected"));
        return false;
      }
      return true;
    } catch {
      setNotice("server unreachable");
      return false;
    }
  }, []);

  const askAgent = useCallback(
    async (agentId: string, question: string): Promise<{ ok: boolean; reason?: string }> => {
      const push = (entry: AskEntry) =>
        setThreads((previous) => ({
          ...previous,
          [agentId]: [...(previous[agentId] ?? []), entry].slice(-12),
        }));

      try {
        const response = await fetch("/api/ask", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agent: agentId, question }),
        });
        const data = await response.json().catch(() => ({}));
        const ok = response.ok && Boolean(data.ok);
        if (!ok) setNotice(String(data.reason ?? "request rejected"));
        push({
          q: question,
          a: String(ok ? data.answer ?? "" : data.reason ?? "request rejected"),
          ok,
          at: Date.now(),
        });
        return { ok, reason: data.reason };
      } catch {
        setNotice("server unreachable");
        push({ q: question, a: "server unreachable", ok: false, at: Date.now() });
        return { ok: false, reason: "server unreachable" };
      }
    },
    [],
  );

  if (!snap) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">CADOBOARD</div>
        <div className="boot-sub">waiting for the bus…</div>
      </div>
    );
  }

  const active =
    snap.busy || snap.goal?.status === "planning" || snap.goal?.status === "running";
  const selectedAgent = snap.agents.find((agent) => agent.id === selected) ?? null;

  const selectAgent = (id: string) => {
    setSelected(id);
    setTab("inspector");
  };

  const submitGoal = async (event: FormEvent) => {
    event.preventDefault();
    const text = goalText.trim();
    if (!text || active) return;
    const ok = await post("/api/goal", { text });
    if (ok) {
      setGoalText("");
      setTab("console");
    }
  };

  const growBoard = async () => {
    if (active) return;
    const ok = await post("/api/extend");
    if (ok) setTab("console");
  };

  const reset = async () => {
    const ok = await post("/api/reset");
    if (ok) setTab("console");
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <b>CADOBOARD</b>
          <span>AGENTS ON A BUS</span>
        </div>

        <form className="goal-form" onSubmit={submitGoal}>
          <input
            className="goal-input"
            value={goalText}
            onChange={(event) => setGoalText(event.target.value)}
            placeholder="Give the board a goal…"
            spellCheck={false}
            aria-label="Goal"
          />
          <button className="btn primary" type="submit" disabled={active || !goalText.trim()}>
            RUN
          </button>
          <button className="btn" type="button" onClick={growBoard} disabled={active}>
            GROW BOARD
          </button>
          <button className="btn ghost" type="button" onClick={reset}>
            RESET
          </button>
        </form>

        <PsuMeter psu={snap.psu} dry={snap.dryMode} />
      </header>

      <main className="main">
        <section className="stage">
          <div className="board-wrap">
            <Board
              agents={snap.agents}
              board={snap.board}
              selected={selected}
              onSelect={selectAgent}
            />
            <PacketLayer packets={packets} geometry={geometry} />
          </div>

          <div className="stage-foot">
            <span className={`dot ${connected ? "on" : "off"}`} />
            <span>{connected ? "bus connected" : "reconnecting…"}</span>
            <span className="sep">·</span>
            <span>tick {snap.tick}</span>
            <span className="sep">·</span>
            <span>{snap.dryMode ? "dry mode — no key" : `model ${snap.model}`}</span>
            <span className="sep">·</span>
            <span>{snap.agents.length} chips</span>
          </div>
        </section>

        <aside className="side">
          <nav className="tabs">
            <button
              className={`tab ${tab === "inspector" ? "active" : ""}`}
              type="button"
              onClick={() => setTab("inspector")}
            >
              INSPECTOR
            </button>
            <button
              className={`tab ${tab === "console" ? "active" : ""}`}
              type="button"
              onClick={() => setTab("console")}
            >
              CONSOLE
            </button>
            <button
              className={`tab ${tab === "board" ? "active" : ""}`}
              type="button"
              onClick={() => setTab("board")}
            >
              BOARD STATE
            </button>
          </nav>

          <div className={`panel-body ${tab === "console" ? "panel-body-console" : ""}`}>
            {tab === "inspector" && (
              <Inspector
                agent={selectedAgent}
                goal={snap.goal}
                cache={snap.cache}
                busy={active}
                thread={threads[selected] ?? []}
                onAsk={askAgent}
              />
            )}
            {tab === "console" && <ConsolePanel logs={snap.logs} />}
            {tab === "board" && (
              <BoardPanel
                board={snap.board}
                cache={snap.cache}
                onRevert={(snapshotId) => {
                  void post("/api/revert", { snapshotId });
                }}
              />
            )}
          </div>
        </aside>
      </main>

      {notice && <div className="notice">{notice}</div>}
    </div>
  );
}
