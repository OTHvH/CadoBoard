import type { AgentView, GoalView } from "@shared/types";

function GoalCard({ goal }: { goal: GoalView }) {
  const active = goal.status === "planning" || goal.status === "running";

  return (
    <section className={`goal-card ${active ? "goal-card-active" : ""}`}>
      <div className="row-between">
        <span className="eyebrow">OPERATOR GOAL</span>
        <span className={`pill pill-goal-${goal.status}`}>{goal.status}</span>
      </div>
      <p className="goal-text">{goal.text}</p>
      {goal.round > 0 && <div className="goal-meta">cycle {goal.round} / 4</div>}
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

function AgentCard({ agent }: { agent: AgentView }) {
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
        {agent.generated && <span className="tag tag-mint">fabricated</span>}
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
    </section>
  );
}

export function Inspector({ agent, goal }: { agent: AgentView | null; goal: GoalView | null }) {
  return (
    <div className="inspector">
      {goal && <GoalCard goal={goal} />}
      {agent ? <AgentCard agent={agent} /> : <div className="empty-small">click a chip on the board</div>}
    </div>
  );
}
