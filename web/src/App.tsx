import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { GoalView } from "@shared/types";
import { NetworkStage } from "./board/NetworkStage";
import { buildGeometry } from "./board/layout";
import { ChatModal } from "./components/ChatModal";
import { Modal } from "./components/Modal";
import { OffersModal } from "./components/OffersModal";
import { PcModal } from "./components/PcModal";
import { PcRack } from "./components/PcRack";
import { PsuMeter } from "./components/PsuMeter";
import { SubagentBay } from "./components/SubagentBay";
import { useBoard } from "./lib/useBoard";
import { ArchivePage } from "./panels/ArchivePage";
import { BoardPanel } from "./panels/BoardPanel";
import { ConsolePanel } from "./panels/Console";
import { AgentModal, GoalModal, PowerModal } from "./panels/DetailModals";
import { Inspector, type AskEntry, type ModelControls } from "./panels/Inspector";
import { SelfPanel } from "./panels/SelfPanel";

type Tab = "inspector" | "system";
type SystemView = "log" | "board" | "self";
type Route = "board" | "archive";
type ModalState =
  | { type: "agent"; id: string }
  | { type: "subagents" }
  | { type: "power" }
  | { type: "goal"; goal: GoalView }
  | { type: "chat" }
  | { type: "pcs"; id: string }
  | { type: "offers" }
  | null;

function readRoute(): Route {
  return window.location.hash.startsWith("#/pcie-1") ? "archive" : "board";
}

function routeLabel(model: string): string {
  if (model === "kado") return "Kado";
  if (model === "openai") return "OpenAI";
  return model.replace(/^free:/, "");
}

export default function App() {
  const { snap, packets, connected } = useBoard();
  const [selected, setSelected] = useState("cpu");
  const [tab, setTab] = useState<Tab>("inspector");
  const [systemView, setSystemView] = useState<SystemView>("log");
  const [goalText, setGoalText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [threads, setThreads] = useState<Record<string, AskEntry[]>>({});
  const [route, setRoute] = useState<Route>(readRoute);
  const [modal, setModal] = useState<ModalState>(null);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /* Pop a run-complete popup when an active goal finishes — except for chat,
     whose answer already lands in the conversation. */
  const prevGoal = useRef<{ id: string; status: string } | null>(null);
  const goalSnapshot = snap?.goal;
  const chatActive = snap?.chatActive ?? null;
  const chatGoalIds = useMemo(() => {
    const ids = new Set<string>();
    for (const conversation of snap?.chats ?? []) {
      for (const message of conversation.messages) {
        if (message.goalId) ids.add(message.goalId);
      }
    }
    return ids;
  }, [snap?.chats]);
  useEffect(() => {
    if (!goalSnapshot) {
      prevGoal.current = null;
      return;
    }
    const prev = prevGoal.current;
    const wasActive = prev?.status === "planning" || prev?.status === "running";
    const justFinished =
      goalSnapshot.status === "done" ||
      goalSnapshot.status === "unverified" ||
      goalSnapshot.status === "blocked" ||
      goalSnapshot.status === "failed" ||
      goalSnapshot.status === "error";
    const fromChat =
      chatActive?.goalId === goalSnapshot.id || chatGoalIds.has(goalSnapshot.id);
    if (prev && prev.id === goalSnapshot.id && wasActive && justFinished && !fromChat) {
      setModal({ type: "goal", goal: { ...goalSnapshot } });
    }
    prevGoal.current = { id: goalSnapshot.id, status: goalSnapshot.status };
  }, [goalSnapshot, chatActive, chatGoalIds]);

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

  const assignAgentModel = useCallback(async (agentId: string, model: string) => {
    try {
      const response = await fetch("/api/agent-model", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent: agentId, model }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) setNotice(String(data.reason ?? "routing rejected"));
      else setNotice(`${agentId} routed → ${routeLabel(model)}`);
    } catch {
      setNotice("server unreachable");
    }
  }, []);

  const assignSubModel = useCallback(async (worker: string, model: string) => {
    try {
      const response = await fetch("/api/subagent-model", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ worker, model }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) setNotice(String(data.reason ?? "model change rejected"));
      else setNotice(`sub:${worker} → ${model}`);
    } catch {
      setNotice("server unreachable");
    }
  }, []);

  const controls: ModelControls = useMemo(
    () => ({
      modelLabel: snap?.modelLabel ?? "",
      openai: snap?.openai,
      freeModels: snap?.freePool.models ?? [],
      freeEnabled: snap?.freePool.enabled ?? false,
      assignments: snap?.assignments ?? {},
      onAssignModel: assignAgentModel,
    }),
    [
      snap?.modelLabel,
      snap?.openai,
      snap?.freePool.models,
      snap?.freePool.enabled,
      snap?.assignments,
      assignAgentModel,
    ],
  );

  const openArchive = useCallback(() => {
    setModal(null);
    if (readRoute() !== "archive") window.location.hash = "#/pcie-1";
    setRoute("archive");
  }, []);

  const closeArchive = useCallback(() => {
    if (window.location.hash.startsWith("#/pcie-1")) window.location.hash = "#/";
    setRoute("board");
  }, []);

  const openPc = useCallback((id: string) => setModal({ type: "pcs", id }), []);
  const openOffers = useCallback(() => setModal({ type: "offers" }), []);

  const researchOffers = useCallback(async () => {
    try {
      const response = await fetch("/api/offers/research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        setNotice(String(data.reason ?? "free-tier scan failed"));
      } else {
        setNotice(
          data.added > 0
            ? `Free-tier scan added ${data.added} new offer${data.added === 1 ? "" : "s"}`
            : "Free-tier scan finished — no new offers found",
        );
      }
    } catch {
      setNotice("server unreachable");
    }
  }, []);

  if (!snap) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">CADOBOARD</div>
        <div className="boot-sub">waiting for the bus…</div>
      </div>
    );
  }

  if (route === "archive") {
    return <ArchivePage archive={snap.archive} onBack={closeArchive} />;
  }

  const active =
    snap.busy || snap.goal?.status === "planning" || snap.goal?.status === "running";
  const selectedAgent = snap.agents.find((agent) => agent.id === selected) ?? null;
  const modalAgent =
    modal?.type === "agent" ? snap.agents.find((agent) => agent.id === modal.id) ?? null : null;

  const selectFromBoard = (id: string) => {
    setSelected(id);
    setTab("inspector");
    if (id === "sub") setModal({ type: "subagents" });
    else setModal({ type: "agent", id });
  };

  const submitGoal = async (event: FormEvent) => {
    event.preventDefault();
    const text = goalText.trim();
    if (!text || active) return;
    const ok = await post("/api/goal", { text });
    if (ok) {
      setGoalText("");
      setTab("inspector");
    }
  };

  const growBoard = async () => {
    if (active) return;
    const ok = await post("/api/extend");
    if (ok) {
      setTab("system");
      setSystemView("log");
    }
  };

  const reset = async () => {
    const ok = await post("/api/reset");
    if (ok) {
      setTab("system");
      setSystemView("log");
    }
  };

  const closeMenu = (event: { currentTarget: HTMLElement }) => {
    const details = event.currentTarget.closest("details");
    if (details) details.open = false;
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
          <button
            className="btn chat-btn"
            type="button"
            onClick={() => setModal({ type: "chat" })}
            title="Open Board Chat — one prompt answered by the whole board, with local history"
          >
            CHAT
            {snap.chats.length > 0 && <span className="badge">{snap.chats.length}</span>}
          </button>
          <button
            className="btn"
            type="button"
            onClick={() => openPc("main")}
            title="Open the PC network rack — main server, simulated PCs and LAN workers"
          >
            PCS
            <span className="badge">{snap.pcs.length}</span>
          </button>
          <details className="menu">
            <summary className="btn menu-summary" aria-label="More board actions" title="More actions">
              ⋯
            </summary>
            <div className="menu-pop">
              <button
                type="button"
                disabled={active}
                onClick={(event) => {
                  closeMenu(event);
                  void growBoard();
                }}
              >
                GROW BOARD
              </button>
              <button
                type="button"
                onClick={(event) => {
                  closeMenu(event);
                  openOffers();
                }}
              >
                FREE ACCESS OFFERS
              </button>
              <button
                type="button"
                onClick={(event) => {
                  closeMenu(event);
                  openArchive();
                }}
              >
                NVMe ARCHIVE
                <span className="badge">{snap.archive.total.toLocaleString()}</span>
              </button>
              <button
                type="button"
                onClick={(event) => {
                  closeMenu(event);
                  void reset();
                }}
              >
                RESET BOARD
              </button>
            </div>
          </details>
        </form>

        <button
          className="psu-button"
          type="button"
          onClick={() => setModal({ type: "power" })}
          title="Open power, free pool & model routing details"
          aria-label="Open power and routing popup"
        >
          <PsuMeter psu={snap.psu} dry={snap.dryMode} />
        </button>
      </header>

      <main className="main">
        <section className="stage">
          <NetworkStage
            snap={snap}
            packets={packets}
            geometry={geometry}
            selected={selected}
            onSelect={selectFromBoard}
            onOpenArchive={openArchive}
            onOpenPc={openPc}
          />

          <PcRack pcs={snap.pcs} onOpen={openPc} />

          <div className="stage-foot">
            <span className={`dot ${connected ? "on" : "off"}`} />
            <span>{connected ? "bus connected" : "reconnecting…"}</span>
            <span className="sep">·</span>
            <span>tick {snap.tick}</span>
            <span className="sep">·</span>
            <span className="foot-model">{snap.modelLabel}</span>
            <span className="sep">·</span>
            <span>{snap.dryMode ? "dry mode" : "Kado live"}</span>
            <span className="sep">·</span>
            <span>
              free {snap.freePool.requestsHour}/{snap.freePool.limitHour || 0} this hr
            </span>
            <span className="sep">·</span>
            <span>archive {snap.archive.total.toLocaleString()}</span>
            <span className="sep">·</span>
            <span>
              {snap.pcs.filter((pc) => pc.role === "sim").length} sim PC
              {snap.pcs.filter((pc) => pc.role === "sim").length === 1 ? "" : "s"}
            </span>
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
              className={`tab ${tab === "system" ? "active" : ""}`}
              type="button"
              onClick={() => setTab("system")}
            >
              SYSTEM
            </button>
          </nav>

          <div className={`panel-body ${tab === "system" ? "panel-body-console" : ""}`}>
            {tab === "inspector" && (
              <Inspector
                agent={selectedAgent}
                goal={snap.goal}
                cache={snap.cache}
                busy={active}
                thread={threads[selected] ?? []}
                onAsk={askAgent}
                controls={controls}
                subagents={snap.subagents}
                pool={snap.freePool}
                threads={threads}
                onSubModel={assignSubModel}
              />
            )}
            {tab === "system" && (
              <div className="system-panel">
                <div className="seg" role="tablist" aria-label="System view">
                  <button
                    type="button"
                    className={systemView === "log" ? "seg-on" : ""}
                    onClick={() => setSystemView("log")}
                  >
                    LOG
                  </button>
                  <button
                    type="button"
                    className={systemView === "board" ? "seg-on" : ""}
                    onClick={() => setSystemView("board")}
                  >
                    BOARD
                  </button>
                  <button
                    type="button"
                    className={systemView === "self" ? "seg-on" : ""}
                    onClick={() => setSystemView("self")}
                  >
                    SELF
                    {snap.self.backlog.filter((item) => item.status === "open" || item.status === "review").length > 0 && (
                      <span className="badge">
                        {snap.self.backlog.filter((item) => item.status === "open" || item.status === "review").length}
                      </span>
                    )}
                  </button>
                </div>
                {systemView === "log" ? (
                  <ConsolePanel logs={snap.logs} />
                ) : systemView === "board" ? (
                  <BoardPanel
                    board={snap.board}
                    cache={snap.cache}
                    onRevert={(snapshotId) => {
                      void post("/api/revert", { snapshotId });
                    }}
                    onOpenArchive={openArchive}
                  />
                ) : (
                  <SelfPanel
                    self={snap.self}
                    audit={snap.audit}
                    permissions={snap.permissions}
                    onNotice={(text) => setNotice(text)}
                  />
                )}
              </div>
            )}
          </div>
        </aside>
      </main>

      {modal?.type === "agent" && modalAgent && (
        <AgentModal
          agent={modalAgent}
          goal={snap.goal}
          thread={threads[modalAgent.id] ?? []}
          busy={active}
          snap={snap}
          packets={packets}
          onAsk={askAgent}
          controls={controls}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.type === "subagents" && (
        <Modal
          eyebrow="FREE SUBAGENT HUB · SUB"
          title="SUB · keyless free models"
          subtitle="Tiny off-budget tasks delegated to public free models. Clicks leave a visible packet trail on the board."
          onClose={() => setModal(null)}
          size="xl"
        >
          <SubagentBay
            subagents={snap.subagents}
            pool={snap.freePool}
            busy={active}
            threads={threads}
            onAsk={askAgent}
            onModel={assignSubModel}
          />
        </Modal>
      )}

      {modal?.type === "power" && <PowerModal snap={snap} onClose={() => setModal(null)} />}

      {modal?.type === "pcs" && (() => {
        const pc = snap.pcs.find((entry) => entry.id === modal.id) ?? snap.pcs[0];
        return pc ? (
          <PcModal
            snap={snap}
            pc={pc}
            controls={controls}
            onClose={() => setModal(null)}
            onOpenOffers={openOffers}
          />
        ) : null;
      })()}

      {modal?.type === "offers" && (
        <OffersModal
          snap={snap}
          onResearch={() => void researchOffers()}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.type === "chat" && (
        <ChatModal
          snap={snap}
          busy={active}
          onClose={() => setModal(null)}
          onOpenArchive={openArchive}
        />
      )}

      {modal?.type === "goal" && (
        <GoalModal
          goal={snap.goal ?? modal.goal}
          onClose={() => setModal(null)}
          onOpenArchive={openArchive}
        />
      )}

      {notice && <div className="notice">{notice}</div>}
    </div>
  );
}
