import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ComponentRole, Packet, PcView, Snapshot } from "@shared/types";
import { Board } from "./Board";
import { PacketLayer } from "./Packets";
import { route, toPathData, type Rect } from "./layout";

const WORLD = { w: 3640, h: 2320 };
const MAIN_RECT: Rect = { x: 1020, y: 720, w: 1600, h: 900 };
const NODE_W = 460;
const NODE_H = 320;

/** Fixed world positions around the main board for simulated & LAN PCs. */
const SATELLITE_SLOTS: { x: number; y: number }[] = [
  { x: 140, y: 220 },
  { x: 120, y: 1000 },
  { x: 420, y: 1860 },
  { x: 3040, y: 220 },
  { x: 3060, y: 1000 },
  { x: 2760, y: 1860 },
  { x: 980, y: 120 },
  { x: 2200, y: 120 },
  { x: 1590, y: 1900 },
];

const SLOT_LABEL: Record<ComponentRole, string> = {
  cpu: "CPU",
  ram: "RAM",
  nic: "NIC",
  gpu: "GPU",
  psu: "PSU",
  hub: "HUB",
};

interface ViewState {
  scale: number;
  tx: number;
  ty: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function fitRect(rect: Rect, w: number, h: number, pad = 0.94): ViewState {
  if (w <= 0 || h <= 0) return { scale: 0.6, tx: 0, ty: 0 };
  const scale = Math.min(w / rect.w, h / rect.h) * pad;
  return {
    scale,
    tx: (w - rect.w * scale) / 2 - rect.x * scale,
    ty: (h - rect.h * scale) / 2 - rect.y * scale,
  };
}

export function NetworkStage({
  snap,
  packets,
  geometry,
  selected,
  onSelect,
  onOpenArchive,
  onOpenPc,
}: {
  snap: Snapshot;
  packets: Packet[];
  geometry: Record<string, Rect>;
  selected: string;
  onSelect: (id: string) => void;
  onOpenArchive: () => void;
  onOpenPc: (id: string) => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<ViewState>({ scale: 0.6, tx: 0, ty: 0 });
  const [panning, setPanning] = useState(false);
  const interacted = useRef(false);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);

  const satellites = useMemo(
    () => snap.pcs.filter((pc) => pc.id !== "main"),
    [snap.pcs],
  );

  const fitAllScale = useCallback(
    (w = size.w, h = size.h) =>
      w > 0 && h > 0 ? Math.min(w / WORLD.w, h / WORLD.h) * 0.98 : 0.26,
    [size.w, size.h],
  );
  const minScale = Math.max(0.08, fitAllScale() * 0.62);
  const maxScale = 2.4;

  /* Measure the viewport and keep the initial view focused on the main board. */
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setSize({ w: Math.max(1, rect.width), h: Math.max(1, rect.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (size.w <= 1 || size.h <= 1) return;
    if (!interacted.current) setView(fitRect(MAIN_RECT, size.w, size.h, 0.86));
  }, [size.w, size.h]);

  const zoomAt = useCallback(
    (nextScale: number, cx: number, cy: number) => {
      interacted.current = true;
      setView((prev) => {
        const scale = clamp(nextScale, minScale, maxScale);
        const ratio = scale / prev.scale;
        return {
          scale,
          tx: cx - (cx - prev.tx) * ratio,
          ty: cy - (cy - prev.ty) * ratio,
        };
      });
    },
    [minScale, maxScale],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      zoomAt(view.scale * factor, size.w / 2, size.h / 2);
    },
    [view.scale, size.w, size.h, zoomAt],
  );

  const fitNetwork = useCallback(() => {
    if (size.w <= 1 || size.h <= 1) return;
    interacted.current = true;
    setView(fitRect({ x: 0, y: 0, ...WORLD }, size.w, size.h, 0.985));
  }, [size.w, size.h]);

  const focusMain = useCallback(() => {
    if (size.w <= 1 || size.h <= 1) return;
    interacted.current = true;
    setView(fitRect(MAIN_RECT, size.w, size.h, 0.86));
  }, [size.w, size.h]);

  /* Wheel zoom around the cursor (non-passive so the page cannot scroll). */
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      interacted.current = true;
      setView((prev) => {
        const scale = clamp(prev.scale * factor, minScale, maxScale);
        const ratio = scale / prev.scale;
        return {
          scale,
          tx: cx - (cx - prev.tx) * ratio,
          ty: cy - (cy - prev.ty) * ratio,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [minScale, maxScale]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (
      target.closest(
        ".net-node, .board-wrap, .net-zoom-controls, .net-minimap, button, a, input, select, textarea",
      )
    ) {
      return;
    }
    interacted.current = true;
    drag.current = { x: event.clientX, y: event.clientY, tx: view.tx, ty: view.ty };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    setView((prev) => ({
      ...prev,
      tx: current.tx + (event.clientX - current.x),
      ty: current.ty + (event.clientY - current.y),
    }));
  };

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setPanning(false);
  };

  const wires = useMemo(
    () =>
      satellites.map((pc, index) => {
        const slot = SATELLITE_SLOTS[index % SATELLITE_SLOTS.length];
        const rect: Rect = { x: slot.x, y: slot.y, w: NODE_W, h: NODE_H };
        return {
          pc,
          slot,
          d: toPathData(route(MAIN_RECT, rect, 3 + index)),
        };
      }),
    [satellites],
  );

  const visibleWorld = {
    x: -view.tx / view.scale,
    y: -view.ty / view.scale,
    w: size.w / view.scale,
    h: size.h / view.scale,
  };

  const minimapClick = (event: ReactMouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const wx = ((event.clientX - rect.left) / rect.width) * WORLD.w;
    const wy = ((event.clientY - rect.top) / rect.height) * WORLD.h;
    interacted.current = true;
    setView((prev) => ({
      ...prev,
      tx: size.w / 2 - wx * prev.scale,
      ty: size.h / 2 - wy * prev.scale,
    }));
  };

  const renderNode = (pc: PcView, slot: { x: number; y: number }) => {
    const ready = pc.components.filter((component) => component.access).length;
    return (
      <div
        key={pc.id}
        className={`net-node net-node-${pc.role} ${pc.online ? "net-node-online" : "net-node-offline"} ${pc.state === "busy" ? "net-node-busy" : ""}`}
        style={{ left: slot.x, top: slot.y, width: NODE_W, height: NODE_H }}
        role="button"
        tabIndex={0}
        onClick={() => onOpenPc(pc.id)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpenPc(pc.id);
          }
        }}
        title={`Open ${pc.name} motherboard`}
      >
        <div className="net-node-head">
          <span className={`net-node-led ${pc.online ? (pc.state === "busy" ? "busy" : "on") : "off"}`} />
          <div className="net-node-title">
            <b>{pc.name}</b>
            <span>
              {pc.simulated ? "SIMULATED PC" : "LAN WORKER"} ·{" "}
              {pc.online ? (pc.state === "busy" ? "busy" : pc.powered ? "online" : "needs access") : "offline"}
            </span>
          </div>
          <span className="net-node-open">open ↗</span>
        </div>
        <div className="net-node-board">
          {pc.components.map((component) => (
            <div
              className={`net-slot ${component.access ? "net-slot-ok" : "net-slot-missing"}`}
              key={component.id}
              title={`${component.name} · ${component.model} · ${component.access ? "access" : "no access"}`}
            >
              <span className="net-slot-role">{SLOT_LABEL[component.role] ?? component.role}</span>
              <span className="net-slot-name">{component.name}</span>
              <span className="net-slot-model">{component.model}</span>
            </div>
          ))}
        </div>
        <div className="net-node-foot">
          <span>
            {ready}/{pc.components.length} access
          </span>
          <span>{pc.host}</span>
          <span>{pc.tasks} tasks</span>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={viewportRef}
      className={`net-viewport ${panning ? "net-viewport-panning" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
    >
      <div
        className="net-world"
        style={{
          width: WORLD.w,
          height: WORLD.h,
          transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
        }}
      >
        <svg
          className="net-wires"
          width={WORLD.w}
          height={WORLD.h}
          viewBox={`0 0 ${WORLD.w} ${WORLD.h}`}
          aria-hidden="true"
        >
          {wires.map(({ pc, d }) => (
            <g
              key={pc.id}
              className={`net-wire ${pc.online ? "net-wire-on" : ""} ${pc.state === "busy" ? "net-wire-busy" : ""}`}
            >
              <path d={d} className="net-wire-shadow" />
              <path d={d} className="net-wire-line" pathLength={1} />
            </g>
          ))}
        </svg>

        <div
          className="net-main"
          style={{
            left: MAIN_RECT.x,
            top: MAIN_RECT.y,
            width: MAIN_RECT.w,
            height: MAIN_RECT.h,
          }}
        >
          <div className="net-main-badge">
            <span className="net-node-led on" />
            <b>MAIN SERVER</b>
            <span>CadoBoard main board</span>
            <span className="net-main-badge-count">
              {satellites.length} PC{satellites.length === 1 ? "" : "s"} connected
            </span>
          </div>
          <div className="board-wrap">
            <div className="board-corner board-corner-tl" />
            <div className="board-corner board-corner-tr" />
            <div className="board-corner board-corner-bl" />
            <div className="board-corner board-corner-br" />
            <Board
              agents={snap.agents}
              board={snap.board}
              selected={selected}
              subagents={snap.subagents}
              archive={snap.archive}
              archiveOpen={false}
              onSelect={onSelect}
              onOpenArchive={onOpenArchive}
            />
            <PacketLayer packets={packets} geometry={geometry} />
            <div className="board-hint">
              click a chip for its dossier · click <b>SUB</b> for free models · click <b>PCIE-1</b> for
              the archive · zoom out for the PC network
            </div>
          </div>
        </div>

        {satellites.map((pc, index) =>
          renderNode(pc, SATELLITE_SLOTS[index % SATELLITE_SLOTS.length]),
        )}
      </div>

      <div className="net-network-head">
        <span className="eyebrow">SIMULATED NETWORK</span>
        <b>MAIN SERVER</b>
        <span>
          {satellites.filter((pc) => pc.simulated).length} simulated PC
          {satellites.filter((pc) => pc.simulated).length === 1 ? "" : "s"}
          {" · "}
          {satellites.filter((pc) => !pc.simulated).length} LAN worker
          {satellites.filter((pc) => !pc.simulated).length === 1 ? "" : "s"}
        </span>
      </div>

      <div className="net-zoom-controls" role="group" aria-label="Network zoom controls">
        <button type="button" onClick={() => zoomBy(1 / 1.2)} title="Zoom out" aria-label="Zoom out">
          −
        </button>
        <span className="net-zoom-pct">{Math.round(view.scale * 100)}%</span>
        <button type="button" onClick={() => zoomBy(1.2)} title="Zoom in" aria-label="Zoom in">
          +
        </button>
        <button type="button" className="net-zoom-fit" onClick={fitNetwork} title="Fit the main server and every connected PC">
          FIT NETWORK
        </button>
        <button type="button" className="net-zoom-fit" onClick={focusMain} title="Focus the main board">
          MAIN SERVER
        </button>
      </div>

      <div className="net-hint">
        scroll to zoom · drag the background to pan · click a connected PC to open its motherboard
      </div>

      <div className="net-minimap" title="Minimap — click to move the view">
        <svg
          viewBox={`0 0 ${WORLD.w} ${WORLD.h}`}
          preserveAspectRatio="xMidYMid meet"
          onClick={minimapClick}
        >
          <rect x={0} y={0} width={WORLD.w} height={WORLD.h} className="net-mini-bg" />
          <rect
            x={MAIN_RECT.x}
            y={MAIN_RECT.y}
            width={MAIN_RECT.w}
            height={MAIN_RECT.h}
            className="net-mini-main"
          />
          {wires.map(({ pc, slot }) => (
            <g key={pc.id}>
              <line
                x1={MAIN_RECT.x + MAIN_RECT.w / 2}
                y1={MAIN_RECT.y + MAIN_RECT.h / 2}
                x2={slot.x + NODE_W / 2}
                y2={slot.y + NODE_H / 2}
                className="net-mini-wire"
              />
              <rect
                x={slot.x}
                y={slot.y}
                width={NODE_W}
                height={NODE_H}
                className={`net-mini-node ${pc.simulated ? "net-mini-sim" : "net-mini-lan"}`}
              />
            </g>
          ))}
          <rect
            x={visibleWorld.x}
            y={visibleWorld.y}
            width={visibleWorld.w}
            height={visibleWorld.h}
            className="net-mini-view"
          />
        </svg>
      </div>
    </div>
  );
}
