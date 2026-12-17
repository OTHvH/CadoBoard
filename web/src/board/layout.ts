import type { BoardView } from "@shared/types";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export const BOARD = { w: 1600, h: 900 };

/** Silicon placement, in board coordinates. */
export const COMPONENTS: Record<string, Rect> = {
  cpu: { x: 280, y: 150, w: 280, h: 280 },
  ram: { x: 690, y: 130, w: 290, h: 350 },
  psu: { x: 1230, y: 120, w: 240, h: 140 },
  sub: { x: 1230, y: 270, w: 240, h: 120 },
  nic: { x: 1250, y: 420, w: 200, h: 120 },
  chipset: { x: 600, y: 520, w: 200, h: 170 },
  bios: { x: 140, y: 560, w: 130, h: 90 },
  clock: { x: 330, y: 600, w: 110, h: 80 },
  gpu: { x: 180, y: 720, w: 520, h: 120 },
};

/**
 * PCIe lanes. PCIE-1 is permanently populated by the NVMe archive card
 * (rendered separately); PCIE-2 is the free lane for fabricated peripherals.
 */
export const STORAGE_RECT: Rect = { x: 900, y: 690, w: 520, h: 92 };

export const SLOTS: Record<string, Rect> = {
  "PCIE-1": STORAGE_RECT,
  "PCIE-2": { x: 900, y: 800, w: 520, h: 80 },
};

export const SLOT_ORDER = ["PCIE-1", "PCIE-2"];

export function centerOf(rect: Rect): Point {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

export function buildGeometry(board: BoardView): Record<string, Rect> {
  const geometry: Record<string, Rect> = { ...COMPONENTS };
  for (const peripheral of board.peripherals) {
    const slot = SLOTS[peripheral.slot];
    if (slot && peripheral.slot !== "PCIE-1") geometry[peripheral.id] = slot;
  }
  return geometry;
}

function edgePoint(rect: Rect, toward: Point): Point {
  const center = centerOf(rect);
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  if (dx === 0 && dy === 0) return center;

  const scaleX = dx === 0 ? Number.POSITIVE_INFINITY : rect.w / 2 / Math.abs(dx);
  const scaleY = dy === 0 ? Number.POSITIVE_INFINITY : rect.h / 2 / Math.abs(dy);
  const scale = Math.min(scaleX, scaleY);

  return { x: center.x + dx * scale, y: center.y + dy * scale };
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

/**
 * Orthogonal Manhattan route between two chips, clipped to their edges so
 * packets appear to leave one die and enter the other.
 */
export function route(a: Rect, b: Rect, seed = 0): Point[] {
  const start = centerOf(a);
  const end = centerOf(b);
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  const jitter = ((seed % 9) - 4) * 7;
  const horizontalFirst = Math.abs(dx) > Math.abs(dy) * 1.15;

  let points: Point[];
  if (horizontalFirst) {
    const midX = start.x + dx / 2 + jitter;
    points = [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
  } else {
    const midY = start.y + dy / 2 + jitter;
    points = [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
  }

  const clipped: Point[] = [edgePoint(a, points[1]), ...points.slice(1, -1), edgePoint(b, points[points.length - 2])];
  return clipped.filter((point, index, all) => {
    if (index === 0) return true;
    const previous = all[index - 1];
    return Math.abs(point.x - previous.x) > 0.5 || Math.abs(point.y - previous.y) > 0.5;
  });
}

export function toPathData(points: Point[]): string {
  if (points.length === 0) return "";
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(" ");
}

/** Decorative copper that is always present, independent of traffic. */
export const STATIC_TRACES: { from: string; to: string; seed: number; weight?: number }[] = [
  { from: "cpu", to: "psu", seed: 2, weight: 2.4 },
  { from: "psu", to: "chipset", seed: 5, weight: 2.4 },
  { from: "cpu", to: "chipset", seed: 1 },
  { from: "cpu", to: "ram", seed: 3 },
  { from: "ram", to: "chipset", seed: 6 },
  { from: "chipset", to: "bios", seed: 7 },
  { from: "chipset", to: "nic", seed: 4 },
  { from: "chipset", to: "gpu", seed: 8 },
  { from: "clock", to: "chipset", seed: 9 },
  { from: "nic", to: "psu", seed: 11, weight: 1.6 },
  { from: "sub", to: "cpu", seed: 5, weight: 2 },
  { from: "sub", to: "chipset", seed: 3, weight: 2 },
  { from: "nic", to: "sub", seed: 4, weight: 1.6 },
];

export function routeFor(from: string, to: string, geometry: Record<string, Rect>): Point[] {
  const a = geometry[from] ?? geometry.chipset ?? COMPONENTS.chipset;
  const b = geometry[to] ?? geometry.chipset ?? COMPONENTS.chipset;
  return route(a, b, hashString(`${from}>${to}`));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
