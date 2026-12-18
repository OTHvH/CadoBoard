import type { PcView } from "@shared/types";

function pcStatus(pc: PcView): string {
  if (pc.role === "main") return pc.state === "busy" ? "main · working" : "main · orchestrator";
  if (!pc.online) return "offline";
  if (!pc.powered) return "needs access";
  return pc.state === "busy" ? "worker · busy" : "worker · ready";
}

/**
 * Slim rack under the board: one clickable card per PC. The main PC is always
 * present; LAN worker PCs appear as soon as they register. Clicking a card
 * opens that PC's motherboard view.
 */
export function PcRack({ pcs, onOpen }: { pcs: PcView[]; onOpen: (id: string) => void }) {
  return (
    <div className="pc-rack" aria-label="Connected PCs">
      <span className="pc-rack-label">PCS</span>
      <div className="pc-rack-list">
        {pcs.map((pc) => {
          const ready = pc.components.filter((component) => component.access).length;
          return (
            <button
              key={pc.id}
              type="button"
              className={`pc-card pc-card-${pc.state}`}
              onClick={() => onOpen(pc.id)}
              title={`Open ${pc.name} motherboard`}
            >
              <span className={`pc-led pc-led-${pc.state}`} />
              <span className="pc-card-text">
                <b>{pc.name}</b>
                <i>{pcStatus(pc)}</i>
              </span>
              <span className="pc-card-access">
                {ready}/{pc.components.length}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
