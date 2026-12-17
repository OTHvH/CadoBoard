import type { PsuView } from "@shared/types";

export function PsuMeter({ psu, dry }: { psu: PsuView; dry: boolean }) {
  const rpmPercent = Math.min(100, (psu.rpm / psu.limitRpm) * 100);
  const requestPercent = Math.min(100, (psu.requestsToday / psu.requestBudget) * 100);
  const tokenPercent = Math.min(100, (psu.tokensToday / psu.tokenBudget) * 100);

  const status = dry ? "dry" : psu.status;

  return (
    <div className={`psu psu-${status}`} title="Power supply: inference budget governor">
      <div className="psu-head">
        <span className={`psu-dot psu-dot-${status}`} />
        <span className="psu-title">PSU</span>
        <span className="psu-status">{status}</span>
      </div>

      <div className="psu-bars">
        <div className="psu-row">
          <span className="psu-label">RPM</span>
          <div className="psu-track">
            <div className="psu-fill psu-fill-amber" style={{ width: `${rpmPercent}%` }} />
          </div>
          <span className="psu-value">
            {psu.rpm}/{psu.limitRpm}
          </span>
        </div>

        <div className="psu-row">
          <span className="psu-label">REQ</span>
          <div className="psu-track">
            <div className="psu-fill psu-fill-mint" style={{ width: `${requestPercent}%` }} />
          </div>
          <span className="psu-value">
            {psu.requestsToday}/{psu.requestBudget}
          </span>
        </div>

        <div className="psu-row">
          <span className="psu-label">TOK</span>
          <div className="psu-track">
            <div className="psu-fill psu-fill-blue" style={{ width: `${tokenPercent}%` }} />
          </div>
          <span className="psu-value">
            {psu.tokensToday.toLocaleString()}/{psu.tokenBudget.toLocaleString()}
          </span>
        </div>
      </div>
    </div>
  );
}
