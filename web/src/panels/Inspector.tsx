import { useState, type FormEvent } from "react";
import type {
  AgentView,
  CacheEntry,
  FreePoolView,
  GoalView,
  OpenAiView,
  SubagentView,
} from "@shared/types";
import { CacheList } from "../components/CacheList";
import { ModelSelect } from "../components/ModelSelect";
import { SubagentBay } from "../components/SubagentBay";
import { ThinkSummary, ThinkTrace } from "../components/ThinkTrace";

export interface AskEntry {
  q: string;
  a: string;
  ok: boolean;
  at: number;
}

export interface ModelControls {
  modelLabel: string;
  openai?: OpenAiView;
  freeModels: string[];
  freeEnabled: boolean;
  assignments: Record<string, string>;
  onAssignModel: (agentId: string, model: string) => void | Promise<void>;
}

function GoalCard({ goal }: { goal: GoalView }) {
  const active = goal.status === "planning" || goal.status === "running";

  return (
    <section className={`goal-card ${active ? "goal-card-active" : ""}`}>
      <div className="row-between">
        <span className="eyebrow">OPERATOR GOAL</span>
        <span className={`pill pill-goal-${goal.status}`}>{goal.status}</span>
      </div>
      <p className="goal-text">{goal.text}</p>
      {goal.think ? (
        <>
          <ThinkSummary think={goal.think} />
          <ThinkTrace goal={goal} />
        </>
      ) : (
        goal.round > 0 && <div className="goal-meta">attempt {goal.round}</div>
      )}
      {goal.result && (
        <div className="block">
          <span className="eyebrow">RESULT</span>
          <p>{goal.result}</p>
        </div>
      )}
      {goal.error && <div className="goal-error">{goal.error}</div>}
    </section>
  );
}

function AgentCard({
  agent,
  busy,
  thread,
  onAsk,
  controls,
}: {
  agent: AgentView;
  busy: boolean;
  thread: AskEntry[];
  onAsk: (agentId: string, question: string) => Promise<{ ok: boolean; reason?: string }>;
  controls: ModelControls;
}) {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || pending || busy) return;
    setPending(true);
    setQuestion("");
    try {
      await onAsk(agent.id, text);
    } finally {
      setPending(false);
    }
  };

  const waiting = pending || (agent.state === "busy" && thread.length > 0);
  const route = controls.assignments[agent.id] ?? "kado";
  const routeLabel =
    route === "openai"
      ? `OpenAI · ${controls.openai?.model ?? "model"}`
      : route.startsWith("free:")
        ? `free pool · ${route.slice(5)}`
        : controls.modelLabel;

  return (
    <section className="agent-card">
      <div className="row-between">
        <div>
          <div className="agent-name">{agent.name}</div>
          <div className="agent-role">{agent.role}</div>
        </div>
        <span className={`pill pill-state-${agent.state}`}>{agent.state}</span>
      </div>

      <div className="tags">
        <span className="tag">{agent.kind}</span>
        {agent.slot && <span className="tag">{agent.slot}</span>}
        {agent.web && <span className="tag tag-mint">web</span>}
        {agent.generated && <span className="tag tag-mint">fabricated</span>}
        {route !== "kado" && <span className="tag tag-amber">routed</span>}
      </div>

      <div className="metrics">
        <div>
          <span>tokens</span>
          <b>{agent.tokens.toLocaleString()}</b>
        </div>
        <div>
          <span>requests</span>
          <b>{agent.requests}</b>
        </div>
        <div>
          <span>faults</span>
          <b>{agent.errors}</b>
        </div>
      </div>

      {agent.task && (
        <div className="block block-amber">
          <span className="eyebrow">CURRENT TASK</span>
          <p>{agent.task}</p>
        </div>
      )}

      {agent.last && (
        <div className="block">
          <span className="eyebrow">LAST RESULT</span>
          <p>{agent.last}</p>
        </div>
      )}

      {!agent.task && !agent.last && <div className="empty-small">idle — waiting on the bus</div>}

      <div className="block route-block">
        <span className="eyebrow">MODEL ROUTING</span>
        <ModelSelect
          value={route}
          modelLabel={controls.modelLabel}
          freeModels={controls.freeModels}
          openai={controls.openai}
          freeEnabled={controls.freeEnabled}
          onChange={(value) => void controls.onAssignModel(agent.id, value)}
        />
        <div className="route-current">{routeLabel}</div>
        <div className="ask-hint">
          Kado turns draw from the PSU rail. Free-pool models never touch the Kado daily budget.
          Applies from this chip&apos;s next call.
        </div>
      </div>

      <div className="block ask-box">
        <span className="eyebrow">ASK {agent.name}</span>
        {thread.length > 0 && (
          <div className="ask-thread">
            {thread.map((entry, index) => (
              <div className={`ask-item ${entry.ok ? "" : "ask-item-err"}`} key={index}>
                <div className="ask-q">you: {entry.q}</div>
                <div className={`ask-a ${entry.ok ? "" : "ask-a-err"}`}>
                  {entry.ok ? entry.a : `no answer — ${entry.a}`}
                </div>
              </div>
            ))}
          </div>
        )}
        <form className="ask-form" onSubmit={submit}>
          <input
            className="ask-input"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder={busy ? "bus busy — wait for the current run…" : `Ask ${agent.name} something…`}
            spellCheck={false}
            aria-label={`Ask ${agent.name}`}
            disabled={busy || pending}
          />
          <button className="btn tiny primary" type="submit" disabled={busy || pending || !question.trim()}>
            {waiting ? "…" : "ASK"}
          </button>
        </form>
        {agent.web && (
          <div className="ask-hint">has live web lookup — it can check current facts when you ask.</div>
        )}
      </div>
    </section>
  );
}

export function Inspector({
  agent,
  goal,
  cache,
  busy,
  thread,
  onAsk,
  controls,
  subagents,
  pool,
  threads,
  onSubModel,
}: {
  agent: AgentView | null;
  goal: GoalView | null;
  cache: CacheEntry[];
  busy: boolean;
  thread: AskEntry[];
  onAsk: (agentId: string, question: string) => Promise<{ ok: boolean; reason?: string }>;
  controls: ModelControls;
  subagents: SubagentView[];
  pool: FreePoolView;
  threads: Record<string, AskEntry[]>;
  onSubModel: (worker: string, model: string) => void | Promise<void>;
}) {
  const isSub = agent?.id === "sub";

  return (
    <div className="inspector">
      {goal && <GoalCard goal={goal} />}
      {isSub ? (
        <section className="agent-card sub-card">
          <div className="row-between">
            <div>
              <div className="agent-name">SUB</div>
              <div className="agent-role">{agent.role}</div>
            </div>
            <span className={`pill pill-state-${agent.state}`}>{agent.state}</span>
          </div>
          <SubagentBay
            subagents={subagents}
            pool={pool}
            busy={busy}
            threads={threads}
            onAsk={onAsk}
            onModel={onSubModel}
          />
        </section>
      ) : agent ? (
        <>
          <AgentCard
            key={agent.id}
            agent={agent}
            busy={busy}
            thread={thread}
            onAsk={onAsk}
            controls={controls}
          />
          {agent.id === "ram" && (
            <section className="agent-card">
              <span className="eyebrow">RECENT CACHE</span>
              <CacheList cache={cache} limit={8} />
            </section>
          )}
        </>
      ) : (
        <div className="empty-small">click a chip on the board</div>
      )}
    </div>
  );
}
