import type { AgentView, ArchiveView, BoardView, SubagentView } from "@shared/types";
import {
  BOARD,
  COMPONENTS,
  SLOTS,
  SLOT_ORDER,
  STATIC_TRACES,
  STORAGE_RECT,
  formatBytes,
  route,
  toPathData,
} from "./layout";

interface Props {
  agents: AgentView[];
  board: BoardView;
  selected: string | null;
  subagents: SubagentView[];
  archive: ArchiveView;
  archiveOpen: boolean;
  onSelect: (id: string) => void;
  onOpenArchive: () => void;
}

function stateOf(agents: AgentView[], id: string): string {
  return agents.find((agent) => agent.id === id)?.state ?? "offline";
}

function Led({ x, y, state }: { x: number; y: number; state: string }) {
  return (
    <g className={`led led-${state}`}>
      <circle cx={x} cy={y} r={11} className="led-halo" />
      <circle cx={x} cy={y} r={4.2} className="led-core" />
    </g>
  );
}

function Pins({
  x,
  y,
  cols,
  rows,
  step,
  r = 2.1,
}: {
  x: number;
  y: number;
  cols: number;
  rows: number;
  step: number;
  r?: number;
}) {
  const dots = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      dots.push(
        <circle
          key={`${row}-${col}`}
          cx={x + col * step}
          cy={y + row * step}
          r={r}
          className="pin"
        />,
      );
    }
  }
  return <g>{dots}</g>;
}

function StaticTraces() {
  return (
    <g className="traces">
      {STATIC_TRACES.map((trace) => {
        const a = COMPONENTS[trace.from];
        const b = COMPONENTS[trace.to];
        if (!a || !b) return null;
        const d = toPathData(route(a, b, trace.seed));
        return (
          <g key={`${trace.from}-${trace.to}`}>
            <path d={d} className="trace-shadow" strokeWidth={trace.weight ?? 2} />
            <path d={d} className="trace-copper" strokeWidth={trace.weight ?? 2} />
          </g>
        );
      })}
    </g>
  );
}

function Cpu({ state, selected, onSelect }: { state: string; selected: boolean; onSelect: () => void }) {
  const rect = COMPONENTS.cpu;
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={14} className="chip-body" />
      <rect
        x={rect.x + 18}
        y={rect.y + 18}
        width={rect.w - 36}
        height={rect.h - 36}
        rx={8}
        className="chip-recess"
      />
      <Pins x={rect.x + 36} y={rect.y + 36} cols={9} rows={9} step={24} />
      <rect
        x={rect.x + 18}
        y={rect.y + 18}
        width={rect.w - 36}
        height={rect.h - 36}
        rx={8}
        className="socket-ring"
      />
      <path
        d={`M ${rect.x - 12} ${rect.y + 26} h -22 M ${rect.x - 12} ${rect.y + 44} h -22 M ${rect.x - 12} ${rect.y + 62} h -22`}
        className="trace-copper"
        strokeWidth={2}
      />
      <Led x={rect.x + rect.w - 14} y={rect.y + 14} state={state} />
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h + 24} className="silk-label" textAnchor="middle">
        CPU0 · LGA-1700
      </text>
    </g>
  );
}

function Ram({ state, selected, onSelect }: { state: string; selected: boolean; onSelect: () => void }) {
  const rect = COMPONENTS.ram;
  const slots = [0, 1, 2, 3];
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      {slots.map((index) => {
        const x = rect.x + 16 + index * 68;
        return (
          <g key={index}>
            <rect x={x} y={rect.y + 16} width={38} height={rect.h - 32} rx={5} className="dimm-slot" />
            <rect x={x + 6} y={rect.y + 30} width={26} height={rect.h - 60} rx={2} className="dimm-body" />
            <rect x={x} y={rect.y + 150} width={38} height={10} className="dimm-notch" />
            {[0, 1, 2, 3, 4, 5, 6, 7].map((pin) => (
              <rect
                key={pin}
                x={x + 6}
                y={rect.y + 40 + pin * 36}
                width={26}
                height={3}
                className="dimm-pin"
              />
            ))}
          </g>
        );
      })}
      <Led x={rect.x + rect.w - 8} y={rect.y + 8} state={state} />
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h + 24} className="silk-label" textAnchor="middle">
        RAM · DDR5 · 4× DIMM
      </text>
    </g>
  );
}

function Chipset({ state, selected, onSelect }: { state: string; selected: boolean; onSelect: () => void }) {
  const rect = COMPONENTS.chipset;
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={10} className="chip-body" />
      <rect
        x={rect.x + 12}
        y={rect.y + 12}
        width={rect.w - 24}
        height={rect.h - 24}
        rx={4}
        className="chip-recess"
      />
      <Pins x={rect.x + 26} y={rect.y + 26} cols={6} rows={5} step={26} r={1.8} />
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h - 26} className="chip-name" textAnchor="middle">
        CHIPSET
      </text>
      <Led x={rect.x + rect.w - 14} y={rect.y + 14} state={state} />
    </g>
  );
}

function SmallChip({
  id,
  title,
  sub,
  state,
  selected,
  onSelect,
}: {
  id: string;
  title: string;
  sub: string;
  state: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const rect = COMPONENTS[id];
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={8} className="chip-body" />
      <rect
        x={rect.x + 8}
        y={rect.y + 8}
        width={rect.w - 16}
        height={rect.h - 16}
        rx={3}
        className="chip-recess"
      />
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h / 2 + 2} className="chip-name" textAnchor="middle">
        {title}
      </text>
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h / 2 + 20} className="chip-sub" textAnchor="middle">
        {sub}
      </text>
      <Led x={rect.x + rect.w - 12} y={rect.y + 12} state={state} />
    </g>
  );
}

function Psu({ state, selected, onSelect }: { state: string; selected: boolean; onSelect: () => void }) {
  const rect = COMPONENTS.psu;
  const pins = [];
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      pins.push(
        <rect
          key={`${row}-${col}`}
          x={rect.x + 20 + col * 17}
          y={rect.y + 30 + row * 34}
          width={9}
          height={20}
          rx={1.5}
          className="atx-pin"
        />,
      );
    }
  }
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={10} className="chip-body" />
      <rect
        x={rect.x + 10}
        y={rect.y + 14}
        width={rect.w - 20}
        height={rect.h - 28}
        rx={4}
        className="chip-recess"
      />
      {pins}
      <Led x={rect.x + 14} y={rect.y + 14} state={state} />
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h + 22} className="silk-label" textAnchor="middle">
        PSU · ATX-24
      </text>
    </g>
  );
}

function Gpu({ state, selected, onSelect }: { state: string; selected: boolean; onSelect: () => void }) {
  const rect = COMPONENTS.gpu;
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={10} className="card-body" />
      <rect x={rect.x} y={rect.y} width={14} height={rect.h} rx={4} className="card-bracket" />
      {[0, 1].map((fan) => {
        const cx = rect.x + 300 + fan * 130;
        const cy = rect.y + rect.h / 2;
        return (
          <g
            key={fan}
            className="fan"
            style={{ transformOrigin: `${cx}px ${cy}px`, animationDuration: state === "busy" ? "0.9s" : "7s" }}
          >
            <circle cx={cx} cy={cy} r={40} className="fan-ring" />
            <circle cx={cx} cy={cy} r={9} className="fan-hub" />
            <path
              d={`M ${cx} ${cy - 34} L ${cx + 10} ${cy - 8} L ${cx} ${cy} Z
                  M ${cx + 29} ${cy + 17} L ${cx + 4} ${cy + 10} L ${cx} ${cy} Z
                  M ${cx - 29} ${cy + 17} L ${cx - 4} ${cy + 10} L ${cx} ${cy} Z
                  M ${cx - 29} ${cy - 17} L ${cx - 4} ${cy - 10} L ${cx} ${cy} Z`}
              className="fan-blade"
            />
          </g>
        );
      })}
      <text x={rect.x + 34} y={rect.y + 38} className="card-title">
        GPU
      </text>
      <text x={rect.x + 34} y={rect.y + 60} className="card-sub">
        x16 · VISUAL CORTEX
      </text>
      <Led x={rect.x + 34} y={rect.y + rect.h - 18} state={state} />
      <rect x={rect.x + 360} y={rect.y + rect.h - 4} width={110} height={18} rx={2} className="pcie-finger" />
    </g>
  );
}

function Nic({ state, selected, onSelect }: { state: string; selected: boolean; onSelect: () => void }) {
  const rect = COMPONENTS.nic;
  return (
    <g className={`chip chip-${state} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={10} className="chip-body" />
      <rect
        x={rect.x + 10}
        y={rect.y + 10}
        width={rect.w - 20}
        height={rect.h - 20}
        rx={4}
        className="chip-recess"
      />
      <rect x={rect.x + 22} y={rect.y + 30} width={44} height={34} rx={3} className="port" />
      <rect x={rect.x + 76} y={rect.y + 30} width={44} height={34} rx={3} className="port" />
      <text x={rect.x + rect.w - 24} y={rect.y + 46} className="chip-name" textAnchor="end">
        NIC
      </text>
      <text x={rect.x + rect.w - 24} y={rect.y + 64} className="chip-sub" textAnchor="end">
        IO · 10GbE
      </text>
      <Led x={rect.x + 16} y={rect.y + rect.h - 16} state={state} />
    </g>
  );
}

function SubHub({
  state,
  workers,
  selected,
  onSelect,
}: {
  state: string;
  workers: SubagentView[];
  selected: boolean;
  onSelect: () => void;
}) {
  const rect = COMPONENTS.sub;
  const busy = workers.filter((worker) => worker.state === "busy").length;
  const errored = workers.filter((worker) => worker.state === "error").length;
  return (
    <g
      className={`chip chip-${state} chip-hub ${selected ? "selected" : ""}`}
      onClick={onSelect}
    >
      <title>
        {`SUB hub — ${workers.length} keyless free subagents · ${busy} busy${errored ? ` · ${errored} fault` : ""}`}
      </title>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={10} className="chip-body" />
      <rect
        x={rect.x + 8}
        y={rect.y + 8}
        width={rect.w - 16}
        height={rect.h - 16}
        rx={4}
        className="chip-recess hub-recess"
      />
      <text x={rect.x + 14} y={rect.y + 30} className="chip-name hub-name">
        SUB
      </text>
      <text x={rect.x + rect.w - 22} y={rect.y + 29} className="chip-sub" textAnchor="end">
        FREE HUB
      </text>
      <text x={rect.x + rect.w - 22} y={rect.y + 43} className="chip-sub" textAnchor="end">
        {busy > 0 ? `${busy} running` : `${workers.length} models`}
      </text>
      {workers.slice(0, 10).map((worker, index) => {
        const col = index % 5;
        const row = Math.floor(index / 5);
        return (
          <circle
            key={worker.id}
            cx={rect.x + 26 + col * 24}
            cy={rect.y + 56 + row * 18}
            r={4.4}
            className={`hub-led hub-led-${worker.state}`}
          >
            <title>{`${worker.name} · ${worker.model} · ${worker.state}`}</title>
          </circle>
        );
      })}
      <text x={rect.x + rect.w - 22} y={rect.y + 78} className="chip-sub" textAnchor="end">
        PCIE-FREE
      </text>
      <text x={rect.x + rect.w / 2} y={rect.y + rect.h - 12} className="hub-foot" textAnchor="middle">
        click to open subagent bay
      </text>
      <Led x={rect.x + rect.w - 14} y={rect.y + 14} state={state} />
    </g>
  );
}

function Nvme({
  archive,
  open,
  onOpen,
}: {
  archive: ArchiveView;
  open: boolean;
  onOpen: () => void;
}) {
  const rect = STORAGE_RECT;
  const fill = Math.max(0.05, Math.min(1, archive.total / 2500));
  const writing = archive.lastAt !== undefined && Date.now() - archive.lastAt < 3500;
  return (
    <g className={`chip chip-storage ${open ? "selected" : ""}`} onClick={onOpen}>
      <title>PCIE-1 · NVMe archive — click to open the storage page</title>
      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={9} className="card-body nvme-body" />
      <rect x={rect.x} y={rect.y} width={13} height={rect.h} rx={4} className="nvme-bar" />
      <rect
        x={rect.x + 28}
        y={rect.y + 18}
        width={58}
        height={rect.h - 36}
        rx={5}
        className="nvme-controller"
      />
      <text x={rect.x + 57} y={rect.y + 46} className="nvme-ctl" textAnchor="middle">
        NVMe
      </text>
      <text x={rect.x + 57} y={rect.y + 62} className="nvme-ctl-sub" textAnchor="middle">
        M.2
      </text>
      <text x={rect.x + 102} y={rect.y + 30} className="card-title">
        CADO ARCHIVE · PCIE-1
      </text>
      <text x={rect.x + 102} y={rect.y + 49} className="card-sub">
        {archive.total.toLocaleString()} entries · {formatBytes(archive.bytes)} · {archive.path}
      </text>
      <rect x={rect.x + 102} y={rect.y + 62} width={280} height={6} rx={3} className="nvme-cap-track" />
      <rect
        x={rect.x + 102}
        y={rect.y + 62}
        width={280 * fill}
        height={6}
        rx={3}
        className="nvme-cap-fill"
      />
      <text x={rect.x + rect.w - 20} y={rect.y + 30} className="card-sub nvme-open" textAnchor="end">
        OPEN ARCHIVE →
      </text>
      {writing && (
        <text x={rect.x + rect.w - 20} y={rect.y + 50} className="card-sub nvme-writing" textAnchor="end">
          ● writing
        </text>
      )}
      <Led x={rect.x + rect.w - 32} y={rect.y + rect.h - 22} state={writing ? "busy" : "idle"} />
    </g>
  );
}

export function Board({
  agents,
  board,
  selected,
  subagents,
  archive,
  archiveOpen,
  onSelect,
  onOpenArchive,
}: Props) {
  const peripheralBySlot = new Map(board.peripherals.map((entry) => [entry.slot, entry]));
  const cpu = stateOf(agents, "cpu");
  const ram = stateOf(agents, "ram");
  const chipset = stateOf(agents, "chipset");
  const bios = stateOf(agents, "bios");
  const clock = stateOf(agents, "clock");
  const psu = stateOf(agents, "psu");
  const gpu = stateOf(agents, "gpu");
  const nic = stateOf(agents, "nic");
  const sub = stateOf(agents, "sub");

  return (
    <svg viewBox={`0 0 ${BOARD.w} ${BOARD.h}`} className="board-svg" role="img" aria-label="CadoBoard motherboard">
      <defs>
        <radialGradient id="pcb" cx="38%" cy="30%" r="85%">
          <stop offset="0%" stopColor="#0c1c17" />
          <stop offset="55%" stopColor="#07120f" />
          <stop offset="100%" stopColor="#040a08" />
        </radialGradient>
        <linearGradient id="chipFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#141d21" />
          <stop offset="100%" stopColor="#0b1215" />
        </linearGradient>
        <pattern id="vias" width="26" height="26" patternUnits="userSpaceOnUse">
          <circle cx="13" cy="13" r="1.1" fill="#1d3a32" />
        </pattern>
        <filter id="soft" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>

      <rect x={0} y={0} width={BOARD.w} height={BOARD.h} fill="url(#pcb)" />
      <rect x={22} y={22} width={BOARD.w - 44} height={BOARD.h - 44} rx={14} className="pcb-edge" />
      <rect x={40} y={40} width={BOARD.w - 80} height={BOARD.h - 80} className="pcb-vias" fill="url(#vias)" />

      <StaticTraces />

      {/* silkscreen */}
      <g className="silk">
        <text x={70} y={78} className="silk-title">
          CADOBOARD
        </text>
        <text x={70} y={96} className="silk-fine">
          REV 1.0 · AGENTS ON A BUS
        </text>
        <text x={70} y={116} className="silk-fine">
          © OTHVH · MADE TO BE LOOKED AT
        </text>
        <text x={70} y={BOARD.h - 40} className="silk-fine">
          J1 · 4-LAYER · 16:9
        </text>
      </g>

      {/* mounting holes */}
      {[
        [40, 40],
        [BOARD.w - 40, 40],
        [40, BOARD.h - 40],
        [BOARD.w - 40, BOARD.h - 40],
      ].map(([cx, cy]) => (
        <g key={`${cx}-${cy}`}>
          <circle cx={cx} cy={cy} r={13} className="mount-ring" />
          <circle cx={cx} cy={cy} r={6.5} fill="#020504" />
        </g>
      ))}

      {/* VRM row above the socket */}
      <g className="vrm">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <rect key={index} x={286 + index * 44} y={84} width={30} height={20} rx={3} className="vrm-choke" />
        ))}
        <text x={562} y={100} className="silk-fine">
          VRM 14+1
        </text>
      </g>

      {/* decoupling capacitors */}
      {[0, 1, 2, 3, 4].map((index) => (
        <g key={index} transform={`translate(196 ${196 + index * 52})`}>
          <rect width={20} height={32} rx={4} className="cap" />
          <ellipse cx={10} cy={3} rx={10} ry={4} className="cap-top" />
        </g>
      ))}

      {/* M.2 and CMOS battery */}
      <g className="silk">
        <rect x={1040} y={612} width={210} height={40} rx={4} className="m2-slot" />
        <text x={1145} y={638} className="silk-fine" textAnchor="middle">
          M.2 · 2280
        </text>
        <circle cx={1150} cy={480} r={27} className="cmos" />
        <circle cx={1150} cy={480} r={19} className="cmos-inner" />
        <text x={1150} y={486} className="silk-fine" textAnchor="middle">
          +
        </text>
        <text x={1150} y={524} className="silk-fine" textAnchor="middle">
          CMOS
        </text>
      </g>

      {/* fan header */}
      <g className="silk">
        <rect x={1060} y={486} width={42} height={22} rx={3} className="fan-header" />
        <text x={1081} y={522} className="silk-fine" textAnchor="middle">
          FAN1
        </text>
      </g>

      <Cpu state={cpu} selected={selected === "cpu"} onSelect={() => onSelect("cpu")} />
      <Ram state={ram} selected={selected === "ram"} onSelect={() => onSelect("ram")} />
      <Chipset state={chipset} selected={selected === "chipset"} onSelect={() => onSelect("chipset")} />
      <SmallChip
        id="bios"
        title="BIOS"
        sub="UEFI"
        state={bios}
        selected={selected === "bios"}
        onSelect={() => onSelect("bios")}
      />
      <SmallChip
        id="clock"
        title="CLK"
        sub="100 MHz"
        state={clock}
        selected={selected === "clock"}
        onSelect={() => onSelect("clock")}
      />
      <Psu state={psu} selected={selected === "psu"} onSelect={() => onSelect("psu")} />
      <SubHub
        state={sub}
        workers={subagents}
        selected={selected === "sub"}
        onSelect={() => onSelect("sub")}
      />
      <Gpu state={gpu} selected={selected === "gpu"} onSelect={() => onSelect("gpu")} />
      <Nic state={nic} selected={selected === "nic"} onSelect={() => onSelect("nic")} />

      {/* PCIE-1: permanent NVMe archive card. Click opens the storage page. */}
      <Nvme archive={archive} open={archiveOpen} onOpen={onOpenArchive} />

      {/* PCIE-2: free lane for fabricated peripherals */}
      {SLOT_ORDER.filter((slotId) => slotId !== "PCIE-1").map((slotId) => {
        const slot = SLOTS[slotId];
        const peripheral = peripheralBySlot.get(slotId);
        if (!peripheral) {
          return (
            <g key={slotId} className="slot-empty">
              <rect
                x={slot.x}
                y={slot.y}
                width={slot.w}
                height={slot.h}
                rx={8}
                className="slot-dashed"
              />
              <text x={slot.x + slot.w / 2} y={slot.y + slot.h / 2 + 4} className="silk-fine" textAnchor="middle">
                {slotId} · FREE
              </text>
            </g>
          );
        }

        const state = stateOf(agents, peripheral.id);
        return (
          <g
            key={slotId}
            className={`chip chip-${state} ${selected === peripheral.id ? "selected" : ""}`}
            onClick={() => onSelect(peripheral.id)}
          >
            <rect x={slot.x} y={slot.y} width={slot.w} height={slot.h} rx={9} className="card-body" />
            <rect x={slot.x} y={slot.y} width={12} height={slot.h} rx={4} className="periph-bar" />
            <text x={slot.x + 28} y={slot.y + 30} className="card-title">
              {peripheral.name.toUpperCase()}
            </text>
            <text x={slot.x + 28} y={slot.y + 52} className="card-sub">
              {peripheral.role.length > 54 ? `${peripheral.role.slice(0, 52)}…` : peripheral.role}
            </text>
            <text x={slot.x + slot.w - 18} y={slot.y + 28} className="card-sub" textAnchor="end">
              {slotId}
            </text>
            <Led x={slot.x + slot.w - 24} y={slot.y + slot.h - 24} state={state} />
          </g>
        );
      })}
    </svg>
  );
}
