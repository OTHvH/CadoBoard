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

/* ------------------------------ thinking mode ------------------------------ */

export type ThinkMode = "think" | "quick";

export type ThinkPhase =
  | "research"
  | "plan"
  | "act"
  | "critique"
  | "refine"
  | "retry"
  | "done"
  | "stop";

export interface ThinkStep {
  n: number;
  phase: ThinkPhase;
  title: string;
  detail?: string;
  verdict?: "pass" | "fail";
  score?: number;
  at: number;
  tokens?: number;
}

export interface ThinkView {
  /** "think" runs the full research/plan/act/critique/refine/retry loop until the bar. */
  mode?: ThinkMode;
  /** Completed plan → act → critique iterations. */
  attempts: number;
  maxAttempts: number;
  /** Latest critic score 0–100. */
  score: number;
  /** Success criteria derived from the goal by BIOS. */
  criteria: string[];
  /** Latest critic gaps / refinement instruction, when not passed. */
  critique?: string;
  steps: ThinkStep[];
}

/* --------------------------- main + worker PCs --------------------------- */

export type PcRole = "main" | "worker" | "sim";
export type ComponentRole = "cpu" | "ram" | "nic" | "gpu" | "psu" | "hub";
export type PcProvider = "kado" | "openai" | "free" | "none";

export interface PcComponentView {
  id: string;
  role: ComponentRole;
  name: string;
  model: string;
  provider: PcProvider;
  /** Access is present (a key is held by that PC, or the model is keyless). Never a secret. */
  access: boolean;
  accessLabel: string;
  state: "ready" | "missing" | "idle";
  note?: string;
}

export type PcState = "main" | "online" | "busy" | "incomplete" | "offline";

export interface PcView {
  id: string;
  name: string;
  /** Main PC orchestrates (main server); LAN workers and simulated PCs execute. */
  role: PcRole;
  /** True for the extra simulated PCs connected to the main server inside the simulation. */
  simulated?: boolean;
  host: string;
  platform?: string;
  state: PcState;
  online: boolean;
  /** Every component has access → the PC can switch on. */
  powered: boolean;
  lastSeen: number;
  components: PcComponentView[];
  tasks: number;
  tokens: number;
  errors: number;
  currentTask?: string;
}

/* -------------------------- free-tier offers -------------------------- */

export type OfferKind = "keyless" | "free-tier";

export interface OfferView {
  id: string;
  name: string;
  kind: OfferKind;
  /** Public home/docs page. */
  url: string;
  /** Where the operator signs up for their own key (never automated). */
  signup?: string;
  /** Env vars to set in .env for the board / OpenAI-compatible rail. */
  envVars?: string[];
  /** Suggested OPENAI_BASE_URL when the provider is OpenAI-compatible. */
  baseUrl?: string;
  models: string[];
  limits?: string;
  notes: string;
  source: "catalog" | "research";
  /** Access this offer provides is already configured on this PC. */
  configured: boolean;
}

export interface OffersView {
  offers: OfferView[];
  lastResearchAt?: number;
  researching: boolean;
  researchError?: string;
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
  /** Persisted thinking trace for an assistant reply (visible in the chat thread). */
  think?: ThinkView;
}

export interface ChatConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Local build folder this conversation is building in (the project scope). */
  folder?: string;
  /** Preferred Board Chat mode for the next prompt (defaults to thinking on). */
  thinking?: boolean;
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
  /** Thinking loop: attempts, scores, criteria and per-step trace. */
  think?: ThinkView;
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
  /** Main PC first, then every worker PC that has registered over the LAN. */
  pcs: PcView[];
  /** Legitimate free-access offers (catalog + public research). */
  offers: OffersView;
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
  | { type: "pcs"; pcs: PcView[] }
  | { type: "offers"; offers: OffersView }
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
