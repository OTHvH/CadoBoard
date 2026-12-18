import { useState, type FormEvent } from "react";
import type { AgentView, CacheEntry, GoalView, Packet, Snapshot } from "@shared/types";
import { ModelSelect } from "../components/ModelSelect";
import { Modal } from "../components/Modal";
import { ThinkSummary, ThinkTrace } from "../components/ThinkTrace";
import type { AskEntry, ModelControls } from "./Inspector";

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour12: false });
}

function AskBox({
  targetId,
  name,
  busy,
  thread,
  onAsk,
  placeholder,
}: {
  targetId: string;
  name: string;
  busy: boolean;
  thread: AskEntry[];
  onAsk: (agentId: string, question: string) => Promise<{ ok: boolean; reason?: string }>;
  placeholder?: string;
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
      await onAsk(targetId, text);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="block ask-box">
      <span className="eyebrow">ASK {name}</span>
      {thread.length > 0 && (
        <div className="ask-thread">
          {thread.map((entry, index) => (
            <div className={`ask-item ${entry.ok ? "" : "ask-item-err"}`} key={index}>
              <div className="ask-q">
                you: {entry.q} <span className="ask-time">{timeOf(entry.at)}</span>
              </div>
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
          placeholder={
            busy
              ? "bus busy — wait for the current run…"
              : placeholder ?? `Ask ${name} something…`
          }
          spellCheck={false}
          aria-label={`Ask ${name}`}
          disabled={busy || pending}
        />
        <button className="btn tiny primary" type="submit" disabled={busy || pending || !question.trim()}>
          {pending ? "…" : "ASK"}
        </button>
      </form>
    </div>
  );
}

export function AgentModal({
  agent,
  goal,
  thread,
  busy,
  snap,
  packets,
  onAsk,
  controls,
  onClose,
}: {
  agent: AgentView;
  goal: GoalView | null;
  thread: AskEntry[];
  busy: boolean;
  snap: Snapshot;
  packets: Packet[];
  onAsk: (agentId: string, question: string) => Promise<{ ok: boolean; reason?: string }>;
  controls: ModelControls;
  onClose: () => void;
}) {
  const route = controls.assignments[agent.id] ?? "kado";
  const routeLabel =
    route === "openai"
      ? `OpenAI · ${controls.openai?.model ?? "model"}`
      : route.startsWith("free:")
        ? `free pool · ${route.slice(5)}`
        : controls.modelLabel;

  const pins = snap.cache.filter(
    (entry: CacheEntry) =>
      entry.by === agent.id || entry.by.startsWith(`${agent.id}:`) || entry.by === `ask:${agent.id}`,
  ).slice(0, 6);
  const traffic = packets
    .filter((packet) => packet.src === agent.id || packet.dst === agent.id)
    .slice(-10)
    .reverse();
  const active = goal && (goal.status === "planning" || goal.status === "running");

  return (
    <Modal
      eyebrow={`CHIP DOSSIER · ${agent.kind.toUpperCase()}${agent.slot ? ` · ${agent.slot}` : ""}`}
      title={agent.name}
      subtitle={agent.role}
      onClose={onClose}
      size="lg"
    >
      <div className="dossier-top">
        <span className={`pill pill-state-${agent.state}`}>{agent.state}</span>
        {agent.web && <span className="tag tag-mint">live web lookup</span>}
        {agent.generated && <span className="tag tag-mint">fabricated on board</span>}
        {agent.synthetic && <span className="tag tag-amber">synthetic hub</span>}
        {active && <span className="tag">goal running</span>}
      </div>

      {goal && (
        <div className={`goal-strip ${active ? "goal-strip-active" : ""}`}>
          <span className="eyebrow">ACTIVE GOAL</span>
          <p>{goal.text}</p>
        </div>
      )}

      <div className="metric-cards">
        <div className="metric-card">
          <span className="eyebrow">TOKENS</span>
          <b>{agent.tokens.toLocaleString()}</b>
        </div>
        <div className="metric-card">
          <span className="eyebrow">REQUESTS</span>
          <b>{agent.requests}</b>
        </div>
        <div className="metric-card">
          <span className="eyebrow">FAULTS</span>
          <b>{agent.errors}</b>
        </div>
        <div className="metric-card">
          <span className="eyebrow">ROUTED TO</span>
          <b className="metric-small">{routeLabel}</b>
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

      <div className="modal-grid">
        <div className="modal-col">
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
              Kado turns draw from the PSU rail. Free-pool models are keyless and never touch the
              Kado daily budget. Applies from the next call.
            </div>
          </div>
          <AskBox
            targetId={agent.id}
            name={agent.name}
            busy={busy}
            thread={thread}
            onAsk={onAsk}
          />
        </div>

        <div className="modal-col">
          <div className="block">
            <span className="eyebrow">PINS ON RAM ({pins.length})</span>
            {pins.length === 0 ? (
              <div className="empty-small">this chip has not pinned anything yet</div>
            ) : (
              <div className="mini-list">
                {pins.map((entry) => (
                  <div className="mini-item" key={entry.key}>
                    <b>{entry.key}</b>
                    <span>{entry.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="block">
            <span className="eyebrow">RECENT BUS TRAFFIC</span>
            {traffic.length === 0 ? (
              <div className="empty-small">no packets seen for this chip in this session</div>
            ) : (
              <div className="packet-list">
                {traffic.map((packet) => (
                  <div className="packet-row" key={packet.id}>
                    <span className="packet-time">{timeOf(packet.at)}</span>
                    <span className={`packet-kind packet-kind-${packet.kind.toLowerCase()}`}>
                      {packet.kind}
                    </span>
                    <span className="packet-route">
                      {packet.src} → {packet.dst}
                    </span>
                    <span className="packet-label">{packet.label}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function RailLinks({
  entries,
  empty,
}: {
  entries: { id: string; name: string; model: string }[];
  empty: string;
}) {
  return (
    <div className="power-links">
      <span className="eyebrow">LINKED MOTHERBOARD COMPONENTS</span>
      {entries.length > 0 ? (
        <div className="power-link-list">
          {entries.map((entry) => (
            <span className="power-link-chip" key={entry.id} title={`${entry.name} · ${entry.model}`}>
              <b>{entry.name}</b>
              <i>{entry.model}</i>
            </span>
          ))}
        </div>
      ) : (
        <div className="power-links-empty">{empty}</div>
      )}
    </div>
  );
}

function GaugeRow({
  label,
  value,
  max,
  className,
}: {
  label: string;
  value: number;
  max: number;
  className: string;
}) {
  const percent = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="psu-row">
      <span className="psu-label">{label}</span>
      <div className="psu-track">
        <div className={`psu-fill ${className}`} style={{ width: `${percent}%` }} />
      </div>
      <span className="psu-value">
        {value.toLocaleString()}/{max.toLocaleString()}
      </span>
    </div>
  );
}

export function PowerModal({
  snap,
  onClose,
}: {
  snap: Snapshot;
  onClose: () => void;
}) {
  const { psu, freePool, openai } = snap;
  const dry = snap.dryMode;
  const openaiRequests = openai?.requestsToday ?? 0;
  const openaiTokens = openai?.tokensToday ?? 0;
  const railEntries = snap.agents
    .filter((agent) => !agent.synthetic)
    .map((agent) => {
      const assignment = snap.assignments[agent.id] ?? "kado";
      const model =
        assignment === "kado"
          ? snap.modelLabel.replace(/^Kado(?: Standard)? · /, "")
          : assignment === "openai"
            ? openai?.model ?? "OpenAI"
            : assignment.startsWith("free:")
              ? assignment.slice(5)
              : assignment;
      return { id: agent.id, name: agent.name, model, assignment };
    });
  const kadoLinked = railEntries.filter((entry) => entry.assignment === "kado");
  const freeLinked = railEntries.filter((entry) => entry.assignment.startsWith("free:"));
  const openaiLinked = railEntries.filter((entry) => entry.assignment === "openai");

  return (
    <Modal
      eyebrow="POWER & ROUTING"
      title="Power supply, free pool & model routing"
      subtitle="Every inference rail on the board and where each chip's turns are served."
      onClose={onClose}
      size="lg"
    >
      <div className="modal-grid">
        <div className="modal-col">
          <section className="power-card">
            <div className="row-between">
              <span className="eyebrow">KADO PSU · PRIMARY RAIL</span>
              <span className={`pill pill-state-${dry ? "idle" : psu.status === "ok" ? "idle" : "busy"}`}>
                {dry ? "dry" : psu.status}
              </span>
            </div>
            <div className="power-model">{snap.modelLabel}</div>
            <div className="power-meta">
              Kado free tier (60 RPM · 5 concurrent · 1,000 req/day · 2M tokens/day) with a safety
              margin applied:
            </div>
            <GaugeRow label="RPM" value={psu.rpm} max={psu.limitRpm} className="psu-fill-amber" />
            <GaugeRow label="ACT" value={psu.active} max={psu.limitActive} className="psu-fill-mint" />
            <GaugeRow label="REQ" value={psu.requestsToday} max={psu.requestBudget} className="psu-fill-mint" />
            <GaugeRow label="TOK" value={psu.tokensToday} max={psu.tokenBudget} className="psu-fill-blue" />
            <div className="power-foot">
              55 RPM cap · 5 concurrent · 1,000 requests/day · 1,950,000 tokens/day. Resets at UTC
              midnight; live counters are in memory, history is in the NVMe archive.
            </div>
            <RailLinks
              entries={kadoLinked}
              empty="No motherboard component is routed to Kado — pick one in the routing table below."
            />
          </section>

          <section className="power-card">
            <div className="row-between">
              <span className="eyebrow">FREE SUBAGENT POOL · KEYLESS</span>
              <span className={`pill ${freePool.enabled ? "pill-free-on" : "pill-state-error"}`}>
                {freePool.enabled ? (freePool.dry ? "dry" : "live") : "disabled"}
              </span>
            </div>
            <div className="power-meta">
              {freePool.enabled
                ? `${freePool.models.length} anonymous models via Kilo AI Gateway — outside the Kado PSU budget.`
                : "Set FREE_ENABLED=1 in .env to bring the free pool online."}
            </div>
            <GaugeRow
              label="1H"
              value={freePool.requestsHour}
              max={freePool.limitHour || 1}
              className="psu-fill-amber"
            />
            <GaugeRow
              label="ACT"
              value={freePool.active}
              max={freePool.limitActive || 1}
              className="psu-fill-mint"
            />
            <div className="power-kv">
              <span>total calls</span>
              <b>{freePool.requestsTotal.toLocaleString()}</b>
              <span>total tokens</span>
              <b>{freePool.tokensTotal.toLocaleString()}</b>
            </div>
            {freePool.mayTrain && freePool.enabled && (
              <div className="bay-warn">
                ⚠ Free models may log or train on prompts. Treat them as public and never paste
                secrets; CadoBoard redacts key-like strings before sending.
              </div>
            )}
            {freePool.lastError && <div className="bay-error">{freePool.lastError}</div>}
            <RailLinks
              entries={[
                ...freeLinked,
                ...(freePool.enabled
                  ? [{ id: "sub-hub", name: "SUB hub", model: `${freePool.models.length} keyless models` }]
                  : []),
              ]}
              empty="No motherboard component uses a free-pool model yet — route one in the table."
            />
          </section>

          <section className="power-card">
            <div className="row-between">
              <span className="eyebrow">OPENAI · OPTIONAL SECONDARY</span>
              <span className={`pill ${openai?.enabled ? "pill-free-on" : "pill-state-idle"}`}>
                {openai?.enabled ? "enabled" : "dormant"}
              </span>
            </div>
            {openai?.enabled ? (
              <>
                <div className="power-meta">
                  Model <b>{openai.model}</b> · routed chips:{" "}
                  {openai.chips.length > 0 ? openai.chips.join(", ") : "none yet — pick in the routing table below"}.
                  OpenAI calls have their own meter and never consume Kado's daily quota.
                </div>
                <div className="power-kv">
                  <span>requests today</span>
                  <b>{openaiRequests.toLocaleString()}</b>
                  <span>tokens today</span>
                  <b>{openaiTokens.toLocaleString()}</b>
                </div>
              </>
            ) : (
              <div className="power-meta">
                OpenAI is wired but dormant. Add <code>OPENAI_API_KEY</code> and <code>OPENAI_MODEL</code>{" "}
                (plus optional <code>OPENAI_BASE_URL</code>, <code>OPENAI_CHIPS</code>) to{" "}
                <code>.env</code> and restart. ChatGPT subscription logins are not API access. The key
                stays on the local server.
              </div>
            )}
            <RailLinks
              entries={openaiLinked}
              empty="No motherboard component is routed to OpenAI — optional and dormant until a key is set."
            />
          </section>
        </div>

        <div className="modal-col">
          <section className="power-card">
            <span className="eyebrow">PER-CHIP MODEL ROUTING</span>
            <div className="power-meta">
              Each chip can route to Kado, OpenAI (when a key is present), or any free-pool model.
              Overrides are saved to <code>workspace/agent-models.json</code>.
            </div>
            <div className="route-table">
              {snap.agents
                .filter((agent) => !agent.synthetic)
                .map((agent) => (
                  <div className="route-row" key={agent.id}>
                    <div className="route-chip">
                      <b>{agent.name}</b>
                      <span>{agent.id}</span>
                    </div>
                    <ModelSelect
                      value={snap.assignments[agent.id] ?? "kado"}
                      modelLabel={snap.modelLabel}
                      freeModels={freePool.models}
                      openai={openai}
                      freeEnabled={freePool.enabled}
                      onChange={(value) => {
                        void fetch("/api/agent-model", {
                          method: "POST",
                          headers: { "content-type": "application/json" },
                          body: JSON.stringify({ agent: agent.id, model: value }),
                        });
                      }}
                    />
                  </div>
                ))}
            </div>
          </section>

          <section className="power-card">
            <span className="eyebrow">ARCHIVE SINK</span>
            <div className="power-kv">
              <span>path</span>
              <b>{snap.archive.path}</b>
              <span>entries</span>
              <b>{snap.archive.total.toLocaleString()}</b>
            </div>
            <div className="power-meta">
              Every log, goal, packet, agent turn, subagent call, cache snapshot and board change is
              appended here and survives restarts. Click the PCIE-1 card on the board to browse it.
            </div>
          </section>
        </div>
      </div>
    </Modal>
  );
}

export function GoalModal({
  goal,
  onClose,
  onOpenArchive,
}: {
  goal: GoalView;
  onClose: () => void;
  onOpenArchive: () => void;
}) {
  const elapsed = Math.max(0, Date.now() - goal.startedAt);
  const seconds = (elapsed / 1000).toFixed(1);
  const done = goal.status === "done";
  return (
    <Modal
      eyebrow="RUN COMPLETE"
      title={done ? "The board delivered a result" : "The run stopped with an error"}
      subtitle="This run and every step inside it are stored in the NVMe archive."
      onClose={onClose}
      size="md"
    >
      <div className="dossier-top">
        <span className={`pill pill-goal-${goal.status}`}>{goal.status}</span>
        <span className="tag">{goal.id}</span>
        <span className="tag">attempt {goal.round} / {goal.think?.maxAttempts ?? 4}</span>
        <span className="tag">elapsed {seconds}s</span>
      </div>
      {goal.think && (
        <div className="block">
          <span className="eyebrow">THINKING LOOP</span>
          <ThinkSummary think={goal.think} />
          <ThinkTrace goal={goal} />
        </div>
      )}
      <div className="block">
        <span className="eyebrow">OPERATOR GOAL</span>
        <p>{goal.text}</p>
      </div>
      {goal.result && (
        <div className="goal-result-big">
          <span className="eyebrow">BOARD ANSWER</span>
          <p>{goal.result}</p>
        </div>
      )}
      {goal.error && <div className="goal-error">{goal.error}</div>}
      <div className="modal-actions">
        <button
          className="btn primary"
          type="button"
          onClick={() => {
            onClose();
            onOpenArchive();
          }}
        >
          OPEN RUN IN NVMe ARCHIVE →
        </button>
        <button className="btn ghost" type="button" onClick={onClose}>
          CLOSE
        </button>
      </div>
    </Modal>
  );
}
