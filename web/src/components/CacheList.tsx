import type { CacheEntry } from "@shared/types";

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour12: false });
}

/** Recent entries on the RAM blackboard — the cache of data the board is holding. */
export function CacheList({ cache, limit = 8 }: { cache: CacheEntry[]; limit?: number }) {
  if (cache.length === 0) {
    return <div className="empty-small">cache empty — nothing on the blackboard yet</div>;
  }

  return (
    <div className="cache-list">
      {cache.slice(0, limit).map((entry) => (
        <div className="cache-item" key={entry.key}>
          <div className="cache-head">
            <span className="cache-key">{entry.key.replace(/^result:/, "")}</span>
            <span className="cache-by">
              {entry.by} · {formatTime(entry.at)}
            </span>
          </div>
          <div className="cache-value">{entry.value}</div>
        </div>
      ))}
    </div>
  );
}
