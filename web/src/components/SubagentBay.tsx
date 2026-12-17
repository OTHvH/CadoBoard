import { useState, type FormEvent } from "react";
import type { FreePoolView, SubagentView } from "@shared/types";
import type { AskEntry } from "../panels/Inspector";

function WorkerCard({
  worker,
  pool,
  busy,
  thread,
  onAsk,
  onModel,
}: {
  worker: SubagentView;
  pool: FreePoolView;
  busy: boolean;
  thread: AskEntry[];
  onAsk: (agentId: string, question: string) => Promise<{ ok: boolean; reason?: string }>;
  onModel: (worker: string, model: string) => void | Promise<void>;
}) {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const disabled = busy || pending || !pool.enabled;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || disabled) return;
    setPending(true);
    setQuestion("");
    try {
      await onAsk(`sub:${worker.id}`, text);
    } finally {
      setPending(false);
    }
  };

  return (
    <article className={`worker-card worker-${worker.state}`}>
      <div className="worker-head">
        <div>
          <div className="worker-name">{worker.name}</div>
          <div className="worker-id">sub:{worker.id}</div>
        </div>
        <span className={`pill pill-state-${worker.state}`}>{worker.state}</span>
      </div>

      <p className="worker-role">{worker.role}</p>

      <select
        className="model-select model-select-sm"
        value={worker.model}
        onChange={(event) => void onModel(worker.id, event.target.value)}
        disabled={!pool.enabled || worker.state === "busy"}
        aria-label={`${worker.name} free model`}
      >
        {pool.models.map((model) => (
          <option key={model} value={model}>
            {model}
          </option>
        ))}
      </select>
      {worker.defaultModel !== worker.model && (
        <div className="worker-default">default: {worker.defaultModel}</div>
      )}

      <div className="worker-meta">
        <span>
          <b>{worker.tokens.toLocaleString()}</b> tok
        </span>
        <span>
          <b>{worker.calls}</b> calls
        </span>
        <span>
          <b>{worker.errors}</b> faults
        </span>
        {worker.lastMs !== undefined && <span>{worker.lastMs} ms</span>}
      </div>

      {worker.actualModel && worker.actualModel !== worker.model && (
        <div className="worker-default">gateway served: {worker.actualModel}</div>
      )}

      {worker.task && (
        <div className="block block-amber worker-task">
          <span className="eyebrow">RUNNING</span>
          <p>{worker.task}</p>
        </div>
      )}

      {worker.last && (
        <div className="worker-last">
          <span className="eyebrow">LAST RESULT</span>
          <p>{worker.last}</p>
        </div>
      )}

      <div className="worker-ask">
        {thread.length > 0 && (
          <div className="ask-thread">
            {thread.slice(-3).map((entry, index) => (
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
            placeholder={disabled ? (pool.enabled ? "bus busy — wait…" : "free pool disabled") : `Ask ${worker.name}…`}
            spellCheck={false}
            aria-label={`Ask ${worker.name}`}
            disabled={disabled}
          />
          <button className="btn tiny primary" type="submit" disabled={disabled || !question.trim()}>
            {pending ? "…" : "ASK"}
          </button>
        </form>
      </div>
    </article>
  );
}

export function SubagentBay({
  subagents,
  pool,
  busy,
  threads,
  onAsk,
  onModel,
}: {
  subagents: SubagentView[];
  pool: FreePoolView;
  busy: boolean;
  threads: Record<string, AskEntry[]>;
  onAsk: (agentId: string, question: string) => Promise<{ ok: boolean; reason?: string }>;
  onModel: (worker: string, model: string) => void | Promise<void>;
}) {
  const hourPercent = pool.limitHour > 0 ? Math.min(100, (pool.requestsHour / pool.limitHour) * 100) : 0;
  const activePercent = pool.limitActive > 0 ? Math.min(100, (pool.active / pool.limitActive) * 100) : 0;

  return (
    <div className="bay">
      <div className="bay-head">
        <div>
          <div className="bay-title">SUB HUB · KEYLESS FREE POOL</div>
          <div className="bay-sub">
            {pool.enabled
              ? pool.dry
                ? "dry mode — free workers answer with local stand-ins"
                : "anonymous free models via Kilo AI Gateway · outside the Kado PSU budget"
              : "disabled — set FREE_ENABLED=1 in .env"}
          </div>
        </div>
        <span className={`pill ${pool.enabled ? "pill-free-on" : "pill-state-error"}`}>
          {pool.enabled ? `${pool.models.length} models` : "off"}
        </span>
      </div>

      <div className="bay-stats">
        <div className="bay-stat">
          <div className="row-between">
            <span className="eyebrow">THIS HOUR</span>
            <b>
              {pool.requestsHour}/{pool.limitHour}
            </b>
          </div>
          <div className="psu-track">
            <div className="psu-fill psu-fill-amber" style={{ width: `${hourPercent}%` }} />
          </div>
        </div>
        <div className="bay-stat">
          <div className="row-between">
            <span className="eyebrow">IN FLIGHT</span>
            <b>
              {pool.active}/{pool.limitActive}
            </b>
          </div>
          <div className="psu-track">
            <div className="psu-fill psu-fill-mint" style={{ width: `${activePercent}%` }} />
          </div>
        </div>
        <div className="bay-stat bay-stat-num">
          <span className="eyebrow">TOTAL TOKENS</span>
          <b>{pool.tokensTotal.toLocaleString()}</b>
        </div>
        <div className="bay-stat bay-stat-num">
          <span className="eyebrow">TOTAL CALLS</span>
          <b>{pool.requestsTotal.toLocaleString()}</b>
        </div>
      </div>

      {pool.mayTrain && pool.enabled && (
        <div className="bay-warn">
          ⚠ Public keyless pool: free models may log or train on prompts. CadoBoard redacts key-like
          strings, but treat everything sent to a free worker as public — never paste secrets.
        </div>
      )}
      {pool.lastError && <div className="bay-error">last free-pool error: {pool.lastError}</div>}

      <div className="worker-grid">
        {subagents.map((worker) => (
          <WorkerCard
            key={worker.id}
            worker={worker}
            pool={pool}
            busy={busy}
            thread={threads[`sub:${worker.id}`] ?? []}
            onAsk={onAsk}
            onModel={onModel}
          />
        ))}
      </div>
    </div>
  );
}
