/**
 * Wire types shared by the server and the browser.
 * Everything here crosses the WebSocket, so keep it JSON-safe.
 */

export type PacketKind =
  | "REQUEST"
  | "RESPONSE"
  | "BROADCAST"
  | "INTERRUPT"
  | "DMA"
  | "POWER";

export type AgentState = "idle" | "busy" | "error" | "offline";

export interface Packet {
  id: string;
  src: string;
  dst: string;
  kind: PacketKind;
  label: string;
  tokens?: number;
  at: number;
  latencyMs: number;
}

export interface AgentView {
  id: string;
  name: string;
  role: string;
  kind: string;
  slot?: string;
  state: AgentState;
  task?: string;
  tokens: number;
  requests: number;
  errors: number;
  last?: string;
  generated?: boolean;
  web?: boolean;
}

export type PsuStatus = "dry" | "ok" | "throttled" | "exhausted";

export interface PsuView {
  status: PsuStatus;
  rpm: number;
  limitRpm: number;
  active: number;
  limitActive: number;
  requestsToday: number;
  requestBudget: number;
  tokensToday: number;
  tokenBudget: number;
}

export interface PeripheralView {
  id: string;
  name: string;
  role: string;
  slot: string;
  createdAt: number;
}

export interface WorkspaceSnapshot {
  id: string;
  at: number;
  label: string;
  files: number;
}

export interface BoardView {
  version: number;
  peripherals: PeripheralView[];
  snapshots: WorkspaceSnapshot[];
  freeSlots: string[];
}

export type LogLevel = "info" | "warn" | "error" | "bus";

export interface LogEntry {
  id: number;
  at: number;
  level: LogLevel;
  agent?: string;
  text: string;
}

export interface BootLine {
  code: string;
  text: string;
}

export type GoalStatus = "idle" | "planning" | "running" | "done" | "error";

export interface GoalView {
  id: string;
  text: string;
  status: GoalStatus;
  round: number;
  result?: string;
  startedAt: number;
  error?: string;
}

export interface CacheEntry {
  key: string;
  value: string;
  by: string;
  at: number;
}

export interface Snapshot {
  tick: number;
  running: boolean;
  busy: boolean;
  dryMode: boolean;
  booted: boolean;
  model: string;
  agents: AgentView[];
  psu: PsuView;
  board: BoardView;
  goal: GoalView | null;
  cache: CacheEntry[];
  logs: LogEntry[];
  boot: BootLine[];
}

export type ServerEvent =
  | { type: "hello"; state: Snapshot }
  | { type: "tick"; tick: number; running: boolean }
  | { type: "packet"; packet: Packet }
  | { type: "agent"; agent: AgentView }
  | { type: "log"; entry: LogEntry }
  | { type: "psu"; psu: PsuView }
  | { type: "board"; board: BoardView }
  | { type: "goal"; goal: GoalView | null }
  | { type: "busy"; busy: boolean }
  | { type: "cache"; cache: CacheEntry[] }
  | { type: "boot"; line: BootLine }
  | { type: "hello-miss"; reason: string };

export type ClientMessage =
  | { type: "goal"; text: string }
  | { type: "extend" }
  | { type: "reset" }
  | { type: "revert"; snapshotId: string }
  | { type: "ping" };

export const AGENT_ORDER = [
  "bios",
  "cpu",
  "ram",
  "chipset",
  "gpu",
  "nic",
  "psu",
  "clock",
] as const;
