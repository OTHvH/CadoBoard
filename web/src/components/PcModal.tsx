import type { ComponentRole, PcComponentView, PcView, Snapshot } from "@shared/types";
import { Modal } from "../components/Modal";
import { ModelSelect } from "../components/ModelSelect";
import type { ModelControls } from "../panels/Inspector";

const SLOT_LABEL: Record<ComponentRole, string> = {
  cpu: "CPU SOCKET",
  ram: "DIMM",
  nic: "PCIE · NIC",
  gpu: "PCIE · GPU",
  psu: "ATX POWER",
  hub: "SUB HUB",
};

const SLOT_ORDER: ComponentRole[] = ["cpu", "ram", "nic", "gpu", "hub", "psu"];

function timeAgo(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  return new Date(at).toLocaleTimeString([], { hour12: false });
}

function Slot({
  component,
  pc,
  controls,
  routeValue,
}: {
  component: PcComponentView;
  pc: PcView;
  controls: ModelControls;
  routeValue?: string;
}) {
  const routable = pc.role === "main" && routeValue !== undefined && component.role !== "hub";
  return (
    <div className={`pc-slot pc-slot-${component.role} ${component.access ? "pc-slot-ok" : "pc-slot-missing"}`}>
      <div className="pc-slot-head">
        <span className="eyebrow">{SLOT_LABEL[component.role]}</span>
        <span className={`pc-access ${component.access ? "pc-access-ok" : "pc-access-missing"}`}>
          {component.access ? "ACCESS ✓" : "NO ACCESS"}
        </span>
      </div>
      <div className="pc-slot-name">{component.name}</div>
      <div className="pc-slot-model" title={component.model}>
        {component.model}
      </div>
      <div className="pc-slot-foot">
        <span className={`pc-slot-state pc-slot-state-${component.access ? "ready" : "missing"}`}>
          {component.accessLabel}
        </span>
        {component.note && <span className="pc-slot-note">{component.note}</span>}
      </div>
      {routable && (
        <div className="pc-slot-route">
          <ModelSelect
            value={routeValue}
            modelLabel={controls.modelLabel}
            freeModels={controls.freeModels}
            openai={controls.openai}
            freeEnabled={controls.freeEnabled}
            onChange={(value) => void controls.onAssignModel(component.id, value)}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Clickable PC motherboard: every component slot shows the model it runs and
 * whether access is present. Main-PC components can be rerouted live (e.g. to
 * a keyless free model); worker-PC components are reported by that PC and can
 * only be changed on that machine — the main PC never receives its keys.
 */
export function PcModal({
  snap,
  pc,
  controls,
  onClose,
  onOpenOffers,
}: {
  snap: Snapshot;
  pc: PcView;
  controls: ModelControls;
  onClose: () => void;
  onOpenOffers: () => void;
}) {
  const main = pc.role === "main";
  const sim = pc.role === "sim";
  const components = [...pc.components].sort(
    (a, b) => SLOT_ORDER.indexOf(a.role) - SLOT_ORDER.indexOf(b.role),
  );
  const missing = components.filter((component) => !component.access);
  const workers = snap.pcs.filter((entry) => entry.role === "worker");
  const lanHost = `${window.location.protocol}//${window.location.hostname}:${window.location.port || "8787"}`;

  return (
    <Modal
      eyebrow={
        main
          ? `MAIN SERVER · ${pc.id}`
          : sim
            ? `SIMULATED PC · ${pc.id}`
            : `WORKER PC · ${pc.id}`
      }
      title={pc.name}
      subtitle={
        main
          ? "The main server: BIOS → CPU0 → chips → synthesis, with the PSU, free pool, project chats and folder tools on this machine."
          : sim
            ? "A simulated PC wired to the main server inside the simulation. It has its own motherboard view with mirrored free-pool components — not a LAN worker."
            : "A server-like executor on your LAN. The main PC queues units here; this PC runs them with its own local models."
      }
      onClose={onClose}
      size="lg"
    >
      <div className="pc-dossier-top">
        <span className={`pill pill-pc-${pc.state}`}>{pc.state}</span>
        <span className={`pill ${pc.powered ? "pill-free-on" : "pill-state-error"}`}>
          {pc.powered ? "POWERED" : "OFF — MISSING ACCESS"}
        </span>
        <span className="tag">{pc.host}</span>
        {pc.platform && <span className="tag">{pc.platform}</span>}
        <span className="tag">{main ? "orchestrator" : sim ? "connected to main server" : `last seen ${timeAgo(pc.lastSeen)}`}</span>
      </div>

      <div className="metric-cards pc-metrics">
        <div className="metric-card">
          <span className="eyebrow">COMPONENTS</span>
          <b>
            {components.length - missing.length}/{components.length}
          </b>
        </div>
        <div className="metric-card">
          <span className="eyebrow">TASKS RUN</span>
          <b>{pc.tasks.toLocaleString()}</b>
        </div>
        <div className="metric-card">
          <span className="eyebrow">TOKENS</span>
          <b>{pc.tokens.toLocaleString()}</b>
        </div>
        <div className="metric-card">
          <span className="eyebrow">FAULTS</span>
          <b>{pc.errors}</b>
        </div>
      </div>

      {pc.currentTask && (
        <div className="block block-amber">
          <span className="eyebrow">CURRENT TASK</span>
          <p>{pc.currentTask}</p>
        </div>
      )}

      {missing.length > 0 && (
        <div className="pc-off-banner">
          <b>This PC is off because {missing.length} component{missing.length === 1 ? "" : "s"} lack access:</b>{" "}
          {missing.map((component) => component.name).join(", ")}.{" "}
          {main
            ? "Route them to a keyless free model below, or add the provider key to .env on this PC and restart."
            : sim
              ? "Enable the keyless free pool (FREE_ENABLED=1) on the main server so simulated PC components have access."
              : "Enable the free pool on that worker PC (FREE_ENABLED=1) or give it its own provider key, then restart it."}{" "}
          <button type="button" className="link-btn" onClick={onOpenOffers}>
            Browse free access offers →
          </button>
        </div>
      )}

      <div className="pc-board">
        <div className="pc-board-label">
          <span className="eyebrow">
            MOTHERBOARD · {main ? "MAIN SERVER" : sim ? "SIMULATED PC" : "WORKER"}
          </span>
          <span className="pc-board-hint">
            {main
              ? "Every slot must have access for the main server to be fully on. Changes apply from the next call."
              : sim
                ? "Simulated node wired to the main server · components mirror keyless free-pool models."
                : "Reported by the worker PC · keys never leave that machine."}
          </span>
        </div>
        <div className="pc-slots">
          {components.map((component) => (
            <Slot
              key={component.id}
              component={component}
              pc={pc}
              controls={controls}
              routeValue={main ? snap.assignments[component.id] : undefined}
            />
          ))}
          {components.length === 0 && (
            <div className="empty-small">
              This PC has not reported any components yet. Restart its worker process and check the
              token.
            </div>
          )}
        </div>
        <div className="pc-traces" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
      </div>

      {main && (
        <div className="pc-connect">
          <span className="eyebrow">CONNECT A WORKER PC ON YOUR LAN</span>
          <ol>
            <li>
              Start the main PC on the LAN: set <code>HOST=0.0.0.0</code> in <code>.env</code> and
              restart.
            </li>
            <li>
              Copy the shared worker token from <code>workspace/worker-token</code> (or set the same{" "}
              <code>WORKER_TOKEN</code>) on both PCs — never paste it into a browser or chat.
            </li>
            <li>
              On the other PC, in the same repo:{" "}
              <code>npm run worker -- {lanHost} "Studio PC"</code>
            </li>
          </ol>
          <p className="pc-connect-note">
            {workers.length === 0
              ? "No worker PCs have registered yet — this rack shows the main PC only."
              : `${workers.filter((worker) => worker.online).length} of ${workers.length} worker PC(s) online. Non-folder units route to ready, powered workers automatically.`}
          </p>
          <button type="button" className="btn primary" onClick={onOpenOffers}>
            FREE ACCESS OFFERS →
          </button>
        </div>
      )}
    </Modal>
  );
}
