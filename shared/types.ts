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
  /** Synthetic chips (SUB hub, NVMe archive) are not in the registry. */
  synthetic?: boolean;
}

/* ----------------------------- free subagents ----------------------------- */

export type SubagentState = "idle" | "busy" | "error";

export interface SubagentView {
  id: string;
  name: string;
  role: string;
  /** Currently assigned free model (editable in the subagent bay). */
  model: string;
  defaultModel: string;
  state: SubagentState;
  task?: string;
  last?: string;
  /** Last model the gateway reported serving (may differ from requested). */
  actualModel?: string;
  calls: number;
  tokens: number;
  errors: number;
  lastAt?: number;
  lastMs?: number;
}

export interface SubagentCall {
  worker: string;
  workerName: string;
  /** Requested model. */
  model: string;
  actualModel?: string;
  task: string;
  answer?: string;
  ok: boolean;
  tokens: number;
  ms: number;
  /** Caller chip id, "cpu", or "operator". */
  by: string;
  at: number;
  error?: string;
}

export interface FreePoolView {
  enabled: boolean;
  dry: boolean;
  requestsHour: number;
  limitHour: number;
  requestsTotal: number;
  tokensTotal: number;
  active: number;
  limitActive: number;
  models: string[];
  /** Kilo's free models may log/train on prompts — the UI warns about this. */
  mayTrain: boolean;
  lastError?: string;
}

/* --------------------------------- chat --------------------------------- */

export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  at: number;
  /** Goal that produced an assistant reply. */
  goalId?: string;
  /** Assistant replies only: whether the board run completed or failed. */
  status?: "done" | "error";
  elapsedMs?: number;
  tokens?: number;
  cycles?: number;
  /** Model label the board was using for the run. */
  model?: string;
  error?: string;
  /** Build folder selected when this message was sent. */
  folder?: string;
  /** Files written into the build folder by this run (relative paths). */
  files?: string[];
}

export interface ChatConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Local build folder this conversation is currently building in. */
  folder?: string;
  messages: ChatMessage[];
}

export interface ChatActive {
  conversationId: string;
  goalId: string;
  startedAt: number;
  /** Build folder for the active prompt, when one was selected. */
  folder?: string;
}

/** A local folder the operator selected for builds (workspace/folders.json). */
export interface FolderView {
  path: string;
  name: string;
  /** Files counted up to two levels deep (capped). */
  fileCount: number;
  /** Top-level entries preview (directories end with "/"). */
  preview: string[];
  exists: boolean;
  addedAt: number;
  lastUsedAt: number;
}

/* -------------------------------- archive -------------------------------- */

export interface ArchiveView {
  total: number;
  bytes: number;
  path: string;
  lastAt?: number;
}

export interface ArchiveStats extends ArchiveView {
  byType: Record<string, number>;
  firstAt?: number;
  startedAt: number;
}

export interface ArchiveEntry {
  seq: number;
  at: number;
  type: string;
  data: any;
}

export interface ArchiveQuery {
  stats: ArchiveStats;
  entries: ArchiveEntry[];
  matched: number;
  /** Active time window applied to the query, if any (epoch ms). */
  from?: number;
  to?: number;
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

export interface OpenAiView {
  enabled: boolean;
  model: string;
  chips: string[];
  requestsToday: number;
  tokensToday: number;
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
  modelLabel: string;
  agents: AgentView[];
  psu: PsuView;
  openai?: OpenAiView;
  subagents: SubagentView[];
  freePool: FreePoolView;
  archive: ArchiveView;
  /** Effective per-chip model routing: "kado" | "openai" | "free:<model>". */
  assignments: Record<string, string>;
  /** Locally persisted chat history, newest conversation first. */
  chats: ChatConversation[];
  /** Set while a chat prompt is running through the board. */
  chatActive: ChatActive | null;
  /** Recently selected local build folders. */
  folders: FolderView[];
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
  | { type: "subagent"; subagent: SubagentView; call?: SubagentCall; pool: FreePoolView }
  | { type: "freepool"; pool: FreePoolView }
  | { type: "assignments"; assignments: Record<string, string> }
  | {
      type: "chat";
      chats: ChatConversation[];
      active: ChatActive | null;
      /** Present when this update adds a message (the one archived). */
      conversation?: ChatConversation;
      message?: ChatMessage;
    }
  | { type: "folders"; folders: FolderView[] }
  | { type: "archive"; archive: ArchiveView }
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
