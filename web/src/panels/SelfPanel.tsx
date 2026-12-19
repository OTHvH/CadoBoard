import { useState } from "react";
import type { AuditEntry, PermissionView, SelfView } from "@shared/types";

function ago(ts?: number): string {
  if (!ts) return "never";
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

async function post(path: string, body?: unknown): Promise<{ ok: boolean; reason?: string; data?: any }> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok && data.ok !== false, reason: data.reason, data };
  } catch {
    return { ok: false, reason: "server unreachable" };
  }
}

/**
 * Self-improvement and autonomy panel: health facts, the improvement backlog,
 * reviewed branches, per-scope grants and the command audit trail.
 */
export function SelfPanel({
  self,
  audit,
  permissions,
  onNotice,
}: {
  self: SelfView;
  audit: AuditEntry[];
  permissions: PermissionView[];
  onNotice: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [kind, setKind] = useState("feature");
  const [priority, setPriority] = useState(3);
  const [scope, setScope] = useState("global");

  const run = async (path: string, body?: unknown, okText?: string) => {
    if (busy) return;
    setBusy(true);
    const result = await post(path, body);
    setBusy(false);
    if (!result.ok) onNotice(result.reason ?? "request rejected");
    else if (okText) onNotice(okText);
    return result;
  };

  const global = permissions.find((entry) => entry.scope === "global");
  const grant = global ?? {
    scope: "global",
    exec: true,
    install: true,
    network: true,
    scripts: true,
    updatedAt: 0,
  };

  const toggleGrant = (key: "exec" | "install" | "network" | "scripts", value: boolean) => {
    void run("/api/permissions", { scope: "global", [key]: value }, `global ${key} → ${value ? "on" : "off"}`);
  };

  const addItem = async () => {
    const text = title.trim();
    if (!text || busy) return;
    const result = await run(
      "/api/self/backlog",
      { title: text, detail: detail.trim(), kind, priority },
      "added to self-improvement backlog",
    );
    if (result?.ok) {
      setTitle("");
      setDetail("");
    }
  };

  const nextDist =
    typeof self.health.distAgeMs === "number"
      ? self.health.distAgeMs < 3_600_000
        ? `${Math.round(self.health.distAgeMs / 60_000)}m old`
        : `${Math.round(self.health.distAgeMs / 3_600_000)}h old`
      : "missing";

  return (
    <div className="self-panel">
      <section className="self-section">
        <div className="self-head">
          <span className="eyebrow">SELF-IMPROVEMENT · WORKTREE + REVIEW</span>
          <span className={`tag ${self.enabled ? "tag-mint" : "tag-quiet"}`}>
            {self.enabled ? (self.auto ? "idle auto" : "manual") : "disabled"}
          </span>
        </div>
        <p className="chat-side-hint">
          Audits the repo, keeps a backlog, and works each item in an isolated git worktree on
          branch <code>cado/self-*</code>. Nothing merges into the live checkout until you press
          APPLY. Idle auto-runs after {self.idleMinutes}m with {self.runsToday}/{self.maxRunsDay}{" "}
          runs today and {self.tokensToday.toLocaleString()}/
          {self.maxTokensDay.toLocaleString()} self tokens.
        </p>

        <div className="self-health">
          <span className={`tag ${self.health.gitDirty ? "tag-warn" : "tag-mint"}`}>
            git {self.health.gitBranch ?? "?"}
            {self.health.gitDirty ? " · dirty" : " · clean"}
          </span>
          <span className="tag">node {self.health.node ?? "?"}</span>
          <span className="tag">dist {nextDist}</span>
          <span className="tag">
            {self.health.files ?? 0} files · {self.health.todos ?? 0} TODO
          </span>
          <span className={`tag ${self.health.typecheck === "pass" ? "tag-mint" : "tag-quiet"}`}>
            typecheck {self.health.typecheck ?? "unknown"}
          </span>
          <span className="tag">audit {ago(self.lastAuditAt)}</span>
          <span className="tag">last run {ago(self.lastRunAt)}</span>
        </div>
        {self.health.lastCommit && (
          <div className="self-commit">
            <code>{self.health.lastCommit}</code>
          </div>
        )}

        <div className="self-actions">
          <button
            type="button"
            className="btn primary"
            disabled={busy || self.running}
            onClick={() => void run("/api/self/audit", {}, "repo audit complete")}
          >
            AUDIT NOW
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || self.running}
            onClick={() => void run("/api/self/run", {}, "self-improvement run started")}
            title="Run the highest-priority open backlog item in a fresh worktree"
          >
            RUN NEXT ITEM
          </button>
          {self.running && <span className="self-running">● working in worktree…</span>}
        </div>
      </section>

      <section className="self-section">
        <div className="self-head">
          <span className="eyebrow">BACKLOG</span>
          <span className="pane-count">{self.backlog.length}</span>
        </div>
        <div className="self-new">
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Improvement title, e.g. Add keyboard shortcuts to Chat"
            spellCheck={false}
            disabled={busy}
          />
          <select value={kind} onChange={(event) => setKind(event.target.value)} disabled={busy}>
            {["bug", "test", "docs", "perf", "feature", "security", "chore"].map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
          <select
            value={priority}
            onChange={(event) => setPriority(Number(event.target.value))}
            disabled={busy}
          >
            {[1, 2, 3, 4, 5].map((entry) => (
              <option key={entry} value={entry}>
                P{entry}
              </option>
            ))}
          </select>
        </div>
        <input
          className="self-detail"
          value={detail}
          onChange={(event) => setDetail(event.target.value)}
          placeholder="Optional detail — what should be true when done"
          spellCheck={false}
          disabled={busy}
        />
        <button
          type="button"
          className="btn"
          disabled={busy || !title.trim()}
          onClick={() => void addItem()}
        >
          ADD TO BACKLOG
        </button>

        <div className="self-list">
          {self.backlog.length === 0 && (
            <div className="empty-small">backlog empty — run an audit or add an item</div>
          )}
          {self.backlog.map((item) => (
            <div className={`self-item self-item-${item.status}`} key={item.id}>
              <div className="self-item-top">
                <span className="tag">{item.kind}</span>
                <span className="tag">P{item.priority}</span>
                <b>{item.title}</b>
                <span className={`tag self-status self-status-${item.status}`}>{item.status}</span>
              </div>
              {item.detail && <p className="self-item-detail">{item.detail}</p>}
              {item.report && <pre className="self-item-report">{item.report}</pre>}
              {item.diffStat && (
                <pre className="self-item-diff">
                  {item.diffStat}
                  {item.branch ? `\n\nbranch ${item.branch}` : ""}
                </pre>
              )}
              <div className="self-item-actions">
                {item.status === "open" && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || self.running}
                    onClick={() => void run("/api/self/run", { id: item.id }, "self-improvement run started")}
                  >
                    RUN
                  </button>
                )}
                {item.status === "review" && (
                  <>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || self.running}
                      onClick={() =>
                        void run(
                          "/api/self/apply",
                          { id: item.id },
                          "applied to live checkout — restart the app to load it",
                        )
                      }
                      title="Merge the reviewed branch into the live checkout (needs a clean working tree)"
                    >
                      APPLY
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || self.running}
                      onClick={() => void run("/api/self/discard", { id: item.id }, "branch discarded")}
                    >
                      DISCARD
                    </button>
                  </>
                )}
                {(item.status === "open" || item.status === "done" || item.status === "dismissed") && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      void fetch("/api/self/backlog", {
                        method: "DELETE",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ id: item.id }),
                      })
                        .then((response) => {
                          if (!response.ok) onNotice("could not remove item");
                        })
                        .catch(() => onNotice("server unreachable"))
                        .finally(() => setBusy(false));
                    }}
                  >
                    REMOVE
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="self-section">
        <div className="self-head">
          <span className="eyebrow">AUTONOMY GRANTS · TEST BENCH</span>
        </div>
        <p className="chat-side-hint">
          Baseline for every scope follows <code>AUTONOMY</code> (
          <code>self</code> = run/install/network auto inside a granted project folder). Override
          here; anything outside a granted folder still asks. <code>install</code> covers{" "}
          <code>npm install</code>; <code>scripts</code> controls install lifecycle scripts.
        </p>
        <div className="self-grants">
          {(["exec", "install", "network", "scripts"] as const).map((key) => (
            <label key={key} className="self-grant-toggle">
              <input
                type="checkbox"
                checked={grant[key]}
                disabled={busy}
                onChange={(event) => toggleGrant(key, event.target.checked)}
              />
              <span>{key}</span>
            </label>
          ))}
        </div>
        <div className="self-new">
          <input
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            placeholder="project:C:\path\to\folder or global"
            spellCheck={false}
            disabled={busy}
          />
          <button
            type="button"
            className="btn"
            disabled={busy || !scope.trim()}
            onClick={() => {
              const match = permissions.find(
                (entry) => entry.scope.toLowerCase() === scope.trim().toLowerCase(),
              );
              void run(
                "/api/permissions",
                {
                  scope: scope.trim(),
                  exec: match?.exec ?? true,
                  install: match?.install ?? true,
                  network: match?.network ?? true,
                  scripts: match?.scripts ?? false,
                },
                `saved grant for ${scope.trim()}`,
              );
            }}
            title="Save the current global defaults (with install scripts off) for that scope"
          >
            SAVE GRANT
          </button>
        </div>
        <div className="self-grant-list">
          {permissions.length === 0 && (
            <div className="empty-small">no explicit grants yet — baseline applies</div>
          )}
          {permissions.map((entry) => (
            <div className="self-grant-row" key={entry.scope}>
              <code>{entry.scope}</code>
              <span>
                {(["exec", "install", "network", "scripts"] as const)
                  .map((key) => `${key}:${entry[key] ? "on" : "off"}`)
                  .join(" · ")}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="self-section">
        <div className="self-head">
          <span className="eyebrow">COMMAND AUDIT · LAST {Math.min(audit.length, 40)}</span>
          <span className="pane-count">{audit.length}</span>
        </div>
        {audit.length === 0 ? (
          <div className="empty-small">nothing run through the bench yet</div>
        ) : (
          <div className="self-audit">
            {audit
              .slice(-40)
              .reverse()
              .map((entry, index) => (
                <div className={`self-audit-row ${entry.ok ? "" : "self-audit-fail"}`} key={`${entry.at}-${index}`}>
                  <span className="self-audit-time">
                    {new Date(entry.at).toLocaleTimeString([], { hour12: false })}
                  </span>
                  <span className="tag">{entry.action}</span>
                  <span className="self-audit-agent">{entry.agent}</span>
                  <code>{entry.command ?? entry.note ?? ""}</code>
                  <span>{entry.exitCode === null || entry.exitCode === undefined ? "" : `exit ${entry.exitCode}`}</span>
                </div>
              ))}
          </div>
        )}
      </section>
    </div>
  );
}
