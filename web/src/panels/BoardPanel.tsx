import type { BoardView, CacheEntry } from "@shared/types";
import { CacheList } from "../components/CacheList";

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour12: false });
}

export function BoardPanel({
  board,
  cache,
  onRevert,
}: {
  board: BoardView;
  cache: CacheEntry[];
  onRevert: (snapshotId: string) => void;
}) {
  return (
    <div className="board-panel">
      <span className="eyebrow">RECENT CACHE — RAM BLACKBOARD</span>
      <CacheList cache={cache} limit={6} />

      <span className="eyebrow">FREE PCIe LANES</span>
      <div className="slot-row">
        {board.freeSlots.length > 0 ? (
          board.freeSlots.map((slot) => (
            <span key={slot} className="tag">
              {slot}
            </span>
          ))
        ) : (
          <span className="dim">none — the board is full</span>
        )}
      </div>

      <span className="eyebrow">FABRICATED PERIPHERALS</span>
      {board.peripherals.length === 0 ? (
        <div className="empty-small">nothing fabricated yet — press GROW BOARD</div>
      ) : (
        board.peripherals.map((peripheral) => (
          <div className="periph" key={peripheral.id}>
            <div className="row-between">
              <b>{peripheral.name}</b>
              <span className="tag">{peripheral.slot}</span>
            </div>
            <p>{peripheral.role}</p>
          </div>
        ))
      )}

      <span className="eyebrow">WORKSPACE SNAPSHOTS</span>
      {board.snapshots.length === 0 ? (
        <div className="empty-small">no snapshots yet — a snapshot is taken before every fabrication</div>
      ) : (
        board.snapshots.map((snapshot) => (
          <div className="snap" key={snapshot.id}>
            <div className="snap-info">
              <b>{snapshot.label}</b>
              <span className="dim">
                {formatTime(snapshot.at)} · {snapshot.files} files · {snapshot.id}
              </span>
            </div>
            <button className="btn tiny" type="button" onClick={() => onRevert(snapshot.id)}>
              REVERT
            </button>
          </div>
        ))
      )}

      <p className="fineprint">
        Fabricated peripherals are written to <code>workspace/peripherals/</code>. Every write is
        snapshotted first, so any snapshot can be restored and the bus re-enumerated immediately.
      </p>
    </div>
  );
}
