import type { GoalView, ThinkStep, ThinkView } from "@shared/types";

const PHASE_LABEL: Record<ThinkStep["phase"], string> = {
  research: "research",
  plan: "plan",
  act: "act",
  verify: "verify",
  critique: "critique",
  refine: "refine",
  retry: "retry",
  need: "need",
  done: "done",
  blocked: "blocked",
  stop: "stop",
};

function pct(value: number): string {
  return `${Math.max(0, Math.min(100, Math.round(value)))}%`;
}

/**
 * Compact one-line summary of the thinking loop, used in the inspector, chat
 * spinner and run-complete popup. Shows attempt, critic score and the latest
 * phase without dumping the whole trace.
 */
export function ThinkSummary({ think, compact }: { think: ThinkView; compact?: boolean }) {
  const latest = think.steps[think.steps.length - 1];
  const quick = think.mode === "quick";
  return (
    <div className={`think-sum ${compact ? "think-sum-compact" : ""}`}>
      <div className="think-sum-row">
        <span className={`think-chip ${quick ? "think-chip-quick" : "think-chip-mode"}`}>
          {quick ? "quick" : "thinking"}
        </span>
        <span className="think-chip">
          attempt {Math.max(1, think.attempts)}/{think.maxAttempts}
        </span>
        <span className={`think-chip ${think.score >= 80 ? "think-chip-ok" : "think-chip-warn"}`}>
          critic {think.score}/100
        </span>
        {latest && (
          <span className={`think-phase think-phase-${latest.phase}`}>{PHASE_LABEL[latest.phase]}</span>
        )}
        {think.verified === true && <span className="think-chip think-chip-ok">verified</span>}
        {think.verified === false && (
          <span className="think-chip think-chip-warn">unverified</span>
        )}
      </div>
      <div className="think-bar" role="progressbar" aria-valuenow={think.score} aria-valuemin={0} aria-valuemax={100}>
        <div
          className={`think-bar-fill ${think.score >= 80 ? "think-bar-ok" : ""}`}
          style={{ width: pct(think.score) }}
        />
      </div>
      {!compact && latest && <div className="think-latest">{latest.title}</div>}
    </div>
  );
}

/** Disclosure list of every research → plan → act → critique → refine → retry step. */
export function ThinkPanel({
  think,
  open = false,
  label = "THINKING TRACE",
  className = "",
}: {
  think: ThinkView;
  open?: boolean;
  label?: string;
  className?: string;
}) {
  if (think.steps.length === 0) return null;
  const quick = think.mode === "quick";
  return (
    <details className={`think-trace think-panel ${className}`} open={open}>
      <summary>
        <span className="eyebrow">{label}</span>
        <span className="think-trace-count">
          {quick ? "quick mode · " : ""}
          {think.steps.length} step{think.steps.length === 1 ? "" : "s"} · {think.attempts}/
          {think.maxAttempts} attempt{think.maxAttempts === 1 ? "" : "s"}
          {think.score > 0 ? ` · critic ${think.score}/100` : ""}
        </span>
      </summary>

      {think.criteria.length > 0 && (
        <div className="think-criteria">
          <span className="eyebrow">SUCCESS CRITERIA</span>
          <ol>
            {think.criteria.map((criterion, index) => (
              <li key={index}>{criterion}</li>
            ))}
          </ol>
        </div>
      )}

      {think.stopReason && (
        <div className="think-stop">
          <span className="eyebrow">WHY IT STOPPED</span>
          <p>{think.stopReason}</p>
        </div>
      )}

      {think.budget && (
        <div className="think-budget">
          <span className="eyebrow">RUN BUDGET</span>
          <p>
            {think.budget.tokens.toLocaleString()} / {think.budget.limit.toLocaleString()} tokens
            {think.verified === true
              ? " · verified"
              : think.verified === false
                ? " · unverified"
                : ""}
          </p>
        </div>
      )}

      {think.runs && think.runs.length > 0 && (
        <div className="think-runs">
          <span className="eyebrow">COMMANDS ACTUALLY RUN · TEST BENCH</span>
          <ul>
            {think.runs.map((run, index) => (
              <li key={`${run.at}-${index}`} className={run.ok ? "think-run-ok" : "think-run-fail"}>
                <code>{run.command}</code>
                <span>
                  exit {run.exitCode ?? "none"}
                  {run.timedOut ? " · timed out" : ""} · {run.ms}ms
                </span>
                {run.output && <pre>{run.output}</pre>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ol className="think-steps">
        {think.steps.map((step) => (
          <li className={`think-step think-step-${step.phase}`} key={`${step.n}-${step.at}`}>
            <div className="think-step-head">
              <span className={`think-phase think-phase-${step.phase}`}>
                {PHASE_LABEL[step.phase]}
              </span>
              <b>{step.title}</b>
              {typeof step.score === "number" && <span className="think-score">{step.score}/100</span>}
              {typeof step.tokens === "number" && step.tokens > 0 && (
                <span className="think-tokens">{step.tokens.toLocaleString()} tok</span>
              )}
            </div>
            {step.detail && <p className="think-step-detail">{step.detail}</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function ThinkTrace({ goal }: { goal: GoalView }) {
  const think = goal.think;
  if (!think) return null;
  return (
    <ThinkPanel
      think={think}
      open={goal.status === "running" || goal.status === "planning"}
      label="THINKING TRACE"
    />
  );
}
