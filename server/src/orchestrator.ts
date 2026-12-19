import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  AgentView,
  ArchiveQuery,
  BoardView,
  BootLine,
  ChatActive,
  ChatConversation,
  ChatMessage,
  ComponentRole,
  FolderView,
  GoalView,
  LogEntry,
  LogLevel,
  OffersView,
  OpenAiView,
  PcComponentView,
  PcRole,
  PcView,
  ServerEvent,
  Snapshot,
  SubagentCall,
  SubagentView,
  ThinkMode,
  ThinkPhase,
  ThinkStep,
  ThinkView,
  BacklogItem,
  ChatStatus,
  PermissionView,
  RunEvidence,
  SelfView,
} from "../../shared/types.ts";
import { ArchiveStore } from "./archive.ts";
import { runCommand } from "./bench.ts";
import { Blackboard } from "./blackboard.ts";
import { Bus } from "./bus.ts";
import { ChatStore } from "./chatstore.ts";
import { config, configExtra } from "./config.ts";
import { FolderStore, ScopedFolder } from "./folders.ts";
import { FreePool } from "./freepool.ts";
import { BudgetError, Governor } from "./governor.ts";
import { chat, LlmError, type ChatOptions, type ChatResult, type ProviderName } from "./llm.ts";
import { OfferStore } from "./offers.ts";
import { Permissions } from "./permissions.ts";
import { loadSubagents, Registry, type SubagentManifest } from "./registry.ts";
import { runTask, type ChatInvoker } from "./runtime.ts";
import {
  BacklogStore,
  auditRepo,
  createWorktree,
  removeWorktree,
  worktreeDiff,
  type Worktree,
} from "./self.ts";
import { WorkerHub, type WorkerResult } from "./workers.ts";
import { Workspace } from "./workspace.ts";
import { parseJson, short, sleep, uid } from "./util.ts";
import type { ToolContext } from "./tools.ts";

interface QueueItem {
  id: string;
  title: string;
  agent: string;
  brief: string;
  done: boolean;
}

interface ModelChoice {
  provider: ProviderName;
  model?: string;
  label: string;
}

const POST_CODES: [string, string][] = [
  ["0x01", "CPU microcode signature verified"],
  ["0x02", "DRAM training — 4 slots, 128K context window"],
  ["0x03", "PCIe enumeration — NVMe archive on PCIE-1, PCIE-2 free"],
  ["0x04", "Power rails nominal — governor armed"],
  ["0x05", "Agent manifests loaded from disk"],
  ["0x06", "Bus arbitration online"],
  ["0x7F", "POST complete — handing control to CPU0"],
];

const EXTEND_BRIEF = [
  "The operator asked the board to grow.",
  "Fabricate exactly one new peripheral agent for the free PCIe slot.",
  "Pick a capability the board genuinely lacks right now, give it a short chip name,",
  "and describe its role in one sentence. Use the write_peripheral tool.",
].join(" ");

async function readJsonMap(path: string): Promise<Record<string, string>> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    if (parsed && typeof parsed === "object") {
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function writeJsonMap(path: string, map: Record<string, string>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(map, null, 2), "utf8");
}

/**
 * Default routing for motherboard components so the main board is not one
 * model repeated everywhere: CPU0, BIOS and NIC (live web lookup) stay on the
 * primary Kado rail, while the other chips run distinct keyless free models.
 * Any operator override in workspace/agent-models.json still wins.
 */
const DEFAULT_FREE_SLOTS: Record<string, number> = {
  ram: 0,
  gpu: 1,
  psu: 2,
  clock: 4,
  chipset: 5,
};

function defaultFreeAssignment(agentId: string): string | undefined {
  if (!config.free.enabled || config.free.models.length === 0) return undefined;
  const slot = DEFAULT_FREE_SLOTS[agentId];
  if (slot === undefined) return undefined;
  const model = config.free.models[slot % config.free.models.length];
  return model ? `free:${model}` : undefined;
}

/** Case-insensitive on Windows; ignores trailing slashes on every platform. */
function folderKey(path?: string): string {
  const clean = (path ?? "").trim().replace(/[\\/]+$/, "");
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

interface SimPcComponentDef {
  id: string;
  role: ComponentRole;
  name: string;
  freeSlot: number;
  note?: string;
}

interface SimPcDef {
  id: string;
  name: string;
  host: string;
  platform: string;
  components: SimPcComponentDef[];
}

/**
 * Extra PCs living inside the simulation, wired to the main board (the main
 * server) in the zoomable network view. They are simulated nodes with their
 * own motherboards and mirrored free-model components — not LAN workers.
 */
const SIM_PCS: SimPcDef[] = [
  {
    id: "sim_builder",
    name: "Builder Node",
    host: "sim://builder",
    platform: "simulated · build workstation",
    components: [
      { id: "cpu", role: "cpu", name: "CPU", freeSlot: 3 },
      { id: "ram", role: "ram", name: "RAM", freeSlot: 4 },
      { id: "gpu", role: "gpu", name: "GPU", freeSlot: 6 },
      { id: "nic", role: "nic", name: "NIC", freeSlot: 7 },
      { id: "psu", role: "psu", name: "PSU", freeSlot: 8 },
    ],
  },
  {
    id: "sim_research",
    name: "Research Node",
    host: "sim://research",
    platform: "simulated · lookup workstation",
    components: [
      { id: "cpu", role: "cpu", name: "CPU", freeSlot: 9 },
      { id: "ram", role: "ram", name: "RAM", freeSlot: 10 },
      { id: "nic", role: "nic", name: "NIC", freeSlot: 5, note: "sim lookup" },
      { id: "psu", role: "psu", name: "PSU", freeSlot: 0 },
    ],
  },
  {
    id: "sim_archive",
    name: "Archive Node",
    host: "sim://archive",
    platform: "simulated · storage and recall",
    components: [
      { id: "cpu", role: "cpu", name: "CPU", freeSlot: 1 },
      { id: "ram", role: "ram", name: "RAM", freeSlot: 2 },
      { id: "gpu", role: "gpu", name: "GPU", freeSlot: 4 },
      { id: "psu", role: "psu", name: "PSU", freeSlot: 3 },
    ],
  },
  {
    id: "sim_render",
    name: "Render Node",
    host: "sim://render",
    platform: "simulated · visual output",
    components: [
      { id: "gpu-a", role: "gpu", name: "GPU A", freeSlot: 5 },
      { id: "gpu-b", role: "gpu", name: "GPU B", freeSlot: 6 },
      { id: "cpu", role: "cpu", name: "CPU", freeSlot: 7 },
      { id: "ram", role: "ram", name: "RAM", freeSlot: 8 },
      { id: "psu", role: "psu", name: "PSU", freeSlot: 9 },
    ],
  },
  {
    id: "sim_test",
    name: "Test Bench",
    host: "sim://test",
    platform: "simulated · verification node",
    components: [
      { id: "cpu", role: "cpu", name: "CPU", freeSlot: 10 },
      { id: "ram", role: "ram", name: "RAM", freeSlot: 0 },
      { id: "nic", role: "nic", name: "NIC", freeSlot: 1 },
      { id: "psu", role: "psu", name: "PSU", freeSlot: 2 },
    ],
  },
  {
    id: "sim_edge",
    name: "Edge Node",
    host: "sim://edge",
    platform: "simulated · lightweight relay",
    components: [
      { id: "cpu", role: "cpu", name: "CPU", freeSlot: 2 },
      { id: "ram", role: "ram", name: "RAM", freeSlot: 3 },
      { id: "nic", role: "nic", name: "NIC", freeSlot: 4 },
      { id: "psu", role: "psu", name: "PSU", freeSlot: 5 },
    ],
  },
];

/**
 * Goals that benefit from a live public-web research step before planning:
 * lookups, current facts, APIs, scraping-like asks and source checks.
 */
function needsResearchFor(text: string): boolean {
  return /\b(search|look ?up|find|research|investigate|current|latest|today|news|price|prices|api|apis|keys?|scrape|scraper|crawl|internet|web|online|free tier|provider|providers|sign ?up|verify|source|sources)\b/i.test(
    text,
  );
}

/** Fold critic gaps into a unit brief so a retry actually targets them. */
function refineBrief(brief: string, gaps: string[], attempt: number): string {
  const clean = brief.trim();
  if (gaps.length === 0) return clean;
  const gapText = gaps.map((gap, index) => `${index + 1}. ${gap}`).join(" ");
  return `${clean}\n\nRETRY ${attempt + 1} — the critic judged the previous attempt incomplete. Close these gaps with concrete, verified results: ${gapText}`;
}

/**
 * The board. Owns the clock, the bus, the blackboard, the power governor, the
 * free subagent pool, the NVMe archive and the run loop that turns an
 * operator goal into bus traffic.
 */
export class Simulation {
  private readonly rawEmit: (event: ServerEvent) => void;
  private readonly archive: ArchiveStore;
  private readonly chatStore: ChatStore;
  private readonly folderStore: FolderStore;
  private readonly bus: Bus;
  private readonly governor: Governor;
  private readonly openaiGovernor: Governor;
  private readonly freePool: FreePool;
  private readonly blackboard: Blackboard;
  private readonly registry: Registry;
  private readonly workspace: Workspace;
  private readonly workerHub: WorkerHub;
  private readonly offerStore: OfferStore;
  private readonly permissions: Permissions;
  private readonly backlog: BacklogStore;

  /** Self-improvement state (idle daemon + manual runs). */
  private selfRunning = false;
  private selfTimer?: NodeJS.Timeout;
  private selfHealth: SelfView["health"] = { typecheck: "unknown" };
  private selfLastAuditAt?: number;
  private selfLastRunAt?: number;
  private selfRunsDay = 0;
  private selfRunsKey = "";
  private selfTokensToday = 0;
  private selfTokensKey = "";
  private lastActivityAt = Date.now();
  /** Capability-request context for the run currently in flight. */
  private activeConversationId?: string;
  private activeFolder?: string;
  private runCommands = 0;
  private runRunBudget = 0;

  private readonly agents = new Map<string, AgentView>();
  private readonly logs: LogEntry[] = [];
  private readonly boot: BootLine[] = [];

  private subagents = new Map<string, SubagentManifest>();
  private readonly subViews = new Map<string, SubagentView>();
  private assignments: Record<string, string> = {};
  private chats: ChatConversation[] = [];
  private chatActive: ChatActive | null = null;

  private tick = 0;
  private logSeq = 0;
  private timer?: NodeJS.Timeout;
  private booted = false;
  private running = false;
  private busy = false;
  private reverting = false;

  private goal: GoalView | null = null;
  private board: BoardView = {
    version: 0,
    peripherals: [],
    snapshots: [],
    freeSlots: ["PCIE-2"],
  };

  constructor(private readonly emit: (event: ServerEvent) => void) {
    this.rawEmit = emit;
    this.archive = new ArchiveStore(config.dirs.archive);
    this.chatStore = new ChatStore(config.dirs.chatLog);
    this.folderStore = new FolderStore(config.dirs.folders, config.root);
    this.blackboard = new Blackboard(() => {
      this.emitEvent({ type: "cache", cache: this.blackboard.list() });
    });
    this.bus = new Bus((event) => this.emitEvent(event));
    this.governor = new Governor((psu) => this.emitEvent({ type: "psu", psu }), config.limits, config.dry);
    this.openaiGovernor = new Governor(() => undefined, config.openai.limits, config.dry);
    this.freePool = new FreePool((pool) => this.emitEvent({ type: "freepool", pool }));
    this.registry = new Registry({
      agents: config.dirs.agents,
      peripherals: `${config.dirs.workspace}/peripherals`,
    });
    this.workspace = new Workspace(config.dirs.workspace);
    this.workerHub = new WorkerHub(() => {
      this.emitEvent({ type: "pcs", pcs: this.pcsView() });
    });
    this.offerStore = new OfferStore(config.dirs.offers);
    this.permissions = new Permissions((event) => this.emitEvent(event));
    this.backlog = new BacklogStore(config.dirs.backlog);
  }

  async init(): Promise<void> {
    await this.workspace.init();
    await this.archive.init();
    await this.offerStore.load();
    await this.permissions.load();
    await this.backlog.load();
    this.chats = await this.chatStore.load();
    await this.folderStore.load();
    await this.loadSubagentRoster();
    this.assignments = await readJsonMap(config.dirs.agentModels);
    await this.reloadAgents(true);
    this.startClock();
    void this.bootSequence();
    this.startSelfLoop();
  }

  /* ----------------------------- archive ----------------------------- */

  /** Send to the wire, append to the NVMe archive, and announce archive growth. */
  private emitEvent(event: ServerEvent): void {
    this.rawEmit(event);
    if (this.archive.record(event)) {
      this.rawEmit({ type: "archive", archive: this.archive.view() });
    }
  }

  archiveQuery(opts: { limit?: number; offset?: number; type?: string; q?: string; from?: number; to?: number }): ArchiveQuery {
    return this.archive.query(opts);
  }

  /* ----------------------------- state ----------------------------- */

  snapshot(): Snapshot {
    return {
      tick: this.tick,
      running: this.running,
      busy: this.busy,
      dryMode: config.dry,
      booted: this.booted,
      model: config.model,
      modelLabel: config.modelLabel,
      agents: [...this.agents.values()].map((agent) => ({ ...agent })),
      psu: this.governor.view(),
      openai: this.openaiView(),
      subagents: [...this.subViews.values()].map((view) => ({ ...view })),
      freePool: this.freePool.view(),
      archive: this.archive.view(),
      assignments: this.effectiveAssignments(),
      chats: this.chatViews(),
      chatActive: this.chatActive ? { ...this.chatActive } : null,
      folders: this.folderStore.list(),
      board: this.board,
      pcs: this.pcsView(),
      offers: this.offerStore.view(),
      capability: this.permissions.pendingView(),
      permissions: this.permissions.view(),
      audit: this.permissions.auditView(),
      self: this.selfView(),
      goal: this.goalView(this.goal),
      cache: this.blackboard.list(),
      logs: this.logs.slice(-180),
      boot: this.boot,
    };
  }

  /* --------------------------- main + worker PCs --------------------------- */

  /** Main PC components are the chips on the board plus the free subagent hub. */
  private mainComponents(): PcComponentView[] {
    const components: PcComponentView[] = [];
    for (const id of ["cpu", "ram", "nic", "gpu", "psu"] as const) {
      const manifest = this.registry.agents.get(id);
      if (!manifest) continue;
      const choice = this.resolveAssignment(id);
      const access =
        choice.provider === "free"
          ? config.free.enabled
          : choice.provider === "openai"
            ? config.openai.enabled
            : !config.dry;
      const accessLabel =
        choice.provider === "free"
          ? access
            ? "keyless · free pool"
            : "free pool disabled"
          : access
            ? choice.provider === "openai"
              ? "OpenAI key present"
              : "Kado key present"
            : config.apiKey
              ? "dry mode"
              : "missing key";
      components.push({
        id,
        role: id as ComponentRole,
        name: manifest.name,
        model: choice.label,
        provider: choice.provider,
        access,
        accessLabel,
        state: access ? "ready" : "missing",
        ...(id === "nic" && manifest.web ? { note: "live web lookup" } : {}),
      });
    }
    if (this.subViews.size > 0) {
      const enabled = config.free.enabled && config.free.models.length > 0;
      components.push({
        id: "sub",
        role: "hub",
        name: "SUB",
        model: enabled ? `${config.free.models.length} keyless free models` : "free pool",
        provider: "free",
        access: enabled,
        accessLabel: enabled ? "keyless" : "free pool disabled",
        state: enabled ? "ready" : "missing",
        note: enabled ? "free models may log prompts" : undefined,
      });
    }
    return components;
  }

  /** The main PC plus every registered LAN worker PC, all clickable in the UI. */
  private pcsView(): PcView[] {
    const components = this.mainComponents();
    let requests = 0;
    let errors = 0;
    for (const agent of this.agents.values()) {
      requests += agent.requests;
      errors += agent.errors;
    }
    const activeGoal = this.goal && (this.goal.status === "planning" || this.goal.status === "running");
    const main: PcView = {
      id: "main",
      name: "CadoBoard Main",
      role: "main",
      host: config.host === "127.0.0.1" ? "localhost" : config.host,
      platform: `${process.platform} ${process.arch} · node ${process.versions.node}`,
      state: !this.booted ? "offline" : this.busy ? "busy" : "main",
      online: this.booted,
      powered: components.length > 0 && components.every((component) => component.access),
      lastSeen: Date.now(),
      components,
      tasks: requests,
      tokens: this.totalAgentTokens(),
      errors,
      ...(activeGoal ? { currentTask: short(this.goal!.text, 120) } : {}),
    };
    return [main, ...this.simulatedPcs(), ...this.workerHub.view()];
  }

  /** Simulated PCs wired to the main board inside the zoomable simulation. */
  private simulatedPcs(): PcView[] {
    const pool = config.free.models;
    const freeOn = config.free.enabled && pool.length > 0;
    const now = Date.now();
    return SIM_PCS.map((def) => {
      const components: PcComponentView[] = def.components.map((component) => {
        const model = pool.length > 0
          ? pool[component.freeSlot % pool.length]
          : "(no free model)";
        return {
          id: component.id,
          role: component.role,
          name: component.name,
          model: model === "(no free model)" ? model : `free · ${model}`,
          provider: "free" as const,
          access: freeOn,
          accessLabel: freeOn ? "keyless · free pool" : "free pool disabled",
          state: freeOn ? ("ready" as const) : ("missing" as const),
          ...(component.note ? { note: component.note } : {}),
        };
      });
      const powered = components.length > 0 && components.every((component) => component.access);
      return {
        id: def.id,
        name: def.name,
        role: "sim" as PcRole,
        simulated: true,
        host: def.host,
        platform: def.platform,
        state: powered ? "online" : "incomplete",
        online: true,
        powered,
        lastSeen: now,
        components,
        tasks: 0,
        tokens: 0,
        errors: 0,
      };
    });
  }

  /* --------------------------- free-tier offers --------------------------- */

  offersView(): OffersView {
    return this.offerStore.view();
  }

  private emitOffers(): void {
    this.emitEvent({ type: "offers", offers: this.offerStore.view() });
  }

  /* ------------------------- LAN worker PCs (bridge) ------------------------- */

  registerWorker(input: {
    name: string;
    host?: string;
    platform?: string;
    components?: unknown;
  }): { ok: boolean; id?: string; heartbeatMs?: number; reason?: string } {
    const result = this.workerHub.register(input);
    if (result.ok) {
      const pcs = this.pcsView();
      const pc = pcs.find((entry) => entry.id === result.id);
      this.log(
        "info",
        `worker PC joined: ${pc?.name ?? input.name} from ${input.host ?? "lan"} · ${pc?.components.length ?? 0} components · ${pc?.powered ? "powered" : "incomplete"}`,
      );
      this.emitEvent({ type: "pcs", pcs });
    }
    return result;
  }

  workerHeartbeat(id: string): boolean {
    return this.workerHub.heartbeat(id);
  }

  workerClaim(
    id: string,
  ): Promise<{ id: string; brief: string; system: string; goalId?: string; goalText?: string } | null | undefined> {
    return this.workerHub.claim(id);
  }

  workerResult(id: string, raw: Record<string, unknown>): boolean {
    const result: WorkerResult = {
      taskId: String(raw.taskId ?? ""),
      ok: raw.ok === true,
      text: typeof raw.text === "string" ? raw.text : "",
      tokens: Number.isFinite(Number(raw.tokens)) ? Number(raw.tokens) : 0,
      ms: Number.isFinite(Number(raw.ms)) ? Number(raw.ms) : 0,
      ...(typeof raw.error === "string" ? { error: raw.error.slice(0, 400) } : {}),
      ...(typeof raw.model === "string" ? { model: raw.model.slice(0, 120) } : {}),
    };
    const accepted = this.workerHub.resolve(id, result);
    if (accepted && !result.ok) {
      this.log("warn", `worker task failed: ${result.error ?? "unknown error"}`, this.workerHub.view().find((pc) => pc.id === id)?.name);
    }
    return accepted;
  }

  /**
   * Research public provider pages for legitimate free tiers using the NIC's
   * web lookup. Bounded to one call, never touches credentials.
   */
  async researchOffers(): Promise<{ ok: boolean; added: number; reason?: string }> {
    if (config.dry) {
      return {
        ok: false,
        added: 0,
        reason: "live web research needs a Kado key (the board is in dry mode) — the curated catalog is still available",
      };
    }
    if (!this.booted) return { ok: false, added: 0, reason: "board is still booting" };
    if (this.busy) return { ok: false, added: 0, reason: "bus busy — wait for the current run" };
    const nic = this.registry.agents.get("nic");
    if (!nic) return { ok: false, added: 0, reason: "NIC agent missing" };

    this.setBusy(true);
    this.setAgent("nic", { state: "busy", task: "research free API tiers" });
    this.log("bus", "operator → nic: research public free-tier API offers", "nic");
    const pending = this.offerStore.research(async (prompt) => {
      const res = await this.call({
        agent: "nic",
        purpose: "research",
        system: nic.system,
        user: prompt,
        meta: { research: "offers", web: true },
        maxTokens: 900,
        web: true,
      });
      return res.text;
    });
    this.emitOffers();
    try {
      const result = await pending;
      if (result.ok) {
        this.log("info", `free-tier research: +${result.added} offer${result.added === 1 ? "" : "s"} from public pages`);
      } else {
        this.log("warn", `free-tier research: ${result.reason ?? "failed"}`);
      }
      return result;
    } catch (error) {
      return { ok: false, added: 0, reason: (error as Error).message };
    } finally {
      this.setAgent("nic", { state: "idle", task: undefined });
      this.emitOffers();
      this.setBusy(false);
    }
  }

  private openaiView(): OpenAiView {
    const view = this.openaiGovernor.view();
    return {
      enabled: config.openai.enabled,
      model: config.openai.model,
      chips: [...config.openai.chips],
      requestsToday: view.requestsToday,
      tokensToday: view.tokensToday,
    };
  }

  private setBusy(value: boolean): void {
    if (this.busy === value) return;
    this.busy = value;
    this.emitEvent({ type: "busy", busy: value });
    this.emitEvent({ type: "pcs", pcs: this.pcsView() });
  }

  /** Depth-copied goal view so queued trace steps never alias live state. */
  private goalView(goal: GoalView | null): GoalView | null {
    if (!goal) return null;
    return {
      ...goal,
      ...(goal.think
        ? {
            think: {
              ...goal.think,
              criteria: [...goal.think.criteria],
              steps: goal.think.steps.map((step) => ({ ...step })),
              ...(goal.think.runs
                ? { runs: goal.think.runs.map((run) => ({ ...run })) }
                : {}),
              ...(goal.think.budget ? { budget: { ...goal.think.budget } } : {}),
            },
          }
        : {}),
    };
  }

  private emitGoal(goal: GoalView): void {
    this.emitEvent({ type: "goal", goal: this.goalView(goal)! });
  }

  /* ----------------------------- clock ----------------------------- */

  private startClock(): void {
    this.timer = setInterval(() => {
      this.tick += 1;
      this.emitEvent({ type: "tick", tick: this.tick, running: this.running });

      if (this.tick % 5 === 0) {
        this.bus.send({ src: "clock", dst: "chipset", kind: "DMA", label: "TSC refresh" });
      }
      if (this.tick % 4 === 0) {
        this.workerHub.tick();
        this.emitEvent({ type: "pcs", pcs: this.pcsView() });
      }
      if (this.tick % 9 === 0) {
        this.bus.send({ src: "chipset", dst: "psu", kind: "POWER", label: "rail poll" });
      }
    }, config.tickMs);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.bus.dispose();
  }

  /** Wait for queued archive / chat-history / folder-list writes (shutdown). */
  async flush(): Promise<void> {
    await Promise.all([
      this.archive.flush(),
      this.chatStore.flush(),
      this.folderStore.flush(),
    ]);
  }

  private async bootSequence(): Promise<void> {
    this.log("info", "power good — POST starting");
    await sleep(300);

    for (const [code, text] of POST_CODES) {
      await sleep(230);
      const line: BootLine = { code, text };
      this.boot.push(line);
      this.emitEvent({ type: "boot", line });
      this.log("info", `${code}  ${text}`);
    }

    this.booted = true;
    this.running = true;
    this.log("info", "NVMe archive armed — every event is appended to archive/events.jsonl");
    if (this.chats.length > 0) {
      this.log(
        "info",
        `chat history restored — ${this.chats.length} conversation${this.chats.length === 1 ? "" : "s"} from archive/chats.jsonl`,
      );
    }
    const savedFolders = this.folderStore.list();
    if (savedFolders.length > 0) {
      this.log(
        "info",
        `build folders remembered — ${savedFolders.length} from workspace/folders.json`,
      );
    }
    this.log(
      "info",
      config.dry
        ? `dry mode — no Kado key, responses are local stand-ins · ${config.modelLabel}`
        : `gateway ${config.baseUrl} · ${config.modelLabel} · free pool ${config.free.enabled ? `${config.free.models.length} models` : "off"}`,
    );
  }

  /* ----------------------------- roster ----------------------------- */

  private async loadSubagentRoster(): Promise<void> {
    this.subagents = await loadSubagents(config.dirs.subagents);
    const saved = await readJsonMap(config.dirs.subagentModels);
    for (const worker of this.subagents.values()) {
      const savedModel = saved[worker.id];
      const model =
        savedModel && config.free.models.includes(savedModel) ? savedModel : worker.model;
      this.subViews.set(worker.id, {
        id: worker.id,
        name: worker.name,
        role: worker.role,
        model,
        defaultModel: worker.model,
        state: "idle",
        calls: 0,
        tokens: 0,
        errors: 0,
      });
    }
  }

  private async reloadAgents(initial = false): Promise<void> {
    if (this.reverting) return;

    const result = await this.registry.load();

    for (const [id, manifest] of this.registry.agents) {
      const existing = this.agents.get(id);
      if (existing) {
        existing.name = manifest.name;
        existing.role = manifest.role;
        existing.kind = manifest.kind;
        existing.slot = manifest.slot;
        existing.generated = manifest.generated;
        existing.web = manifest.web;
      } else {
        this.agents.set(id, {
          id,
          name: manifest.name,
          role: manifest.role,
          kind: manifest.kind,
          slot: manifest.slot,
          state: "idle",
          tokens: 0,
          requests: 0,
          errors: 0,
          generated: manifest.generated,
          web: manifest.web,
        });
      }
    }

    for (const id of [...this.agents.keys()]) {
      if (id === "sub") continue;
      if (!this.registry.agents.has(id)) this.agents.delete(id);
    }

    if (!this.agents.has("sub")) {
      this.agents.set("sub", {
        id: "sub",
        name: "SUB",
        role: "Free subagent hub — dispatches small tasks to keyless models outside the Kado budget.",
        kind: "hub",
        state: "idle",
        tokens: 0,
        requests: 0,
        errors: 0,
        synthetic: true,
      });
    }

    const peripherals = await this.workspace.listPeripherals();
    this.board = {
      version: this.board.version + 1,
      peripherals: peripherals.map((entry) => ({
        id: entry.id,
        name: entry.name,
        role: entry.role,
        slot: entry.slot,
        createdAt: entry.createdAt,
      })),
      snapshots: await this.workspace.listSnapshots(),
      freeSlots: this.workspace.freeSlots(peripherals.map((entry) => entry.slot)),
    };

    this.syncSubHub(false);
    this.emitEvent({ type: "board", board: this.board });
    for (const agent of this.agents.values()) this.emitEvent({ type: "agent", agent: { ...agent } });

    if (!initial && result.added.length > 0) {
      this.log("info", `hot-plug: ${result.added.join(", ")}`);
    }
    if (!initial && result.removed.length > 0) {
      this.log("warn", `removed: ${result.removed.join(", ")}`);
    }

    if (!initial && this.registry.failures >= 3) await this.watchdog();
  }

  private async watchdog(): Promise<void> {
    const latest = await this.workspace.latestSnapshot();
    if (!latest) return;

    this.reverting = true;
    try {
      this.log(
        "error",
        `manifest watchdog tripped (${this.registry.lastError ?? "invalid manifest"}) — rolling back to ${latest.label}`,
      );
      await this.workspace.revert(latest.id);
      this.registry.failures = 0;
    } finally {
      this.reverting = false;
    }
    await this.reloadAgents(true);
    this.log("warn", `board restored to snapshot ${latest.id}`);
  }

  /* --------------------------- model routing --------------------------- */

  private effectiveAssignment(agentId: string): string {
    const stored = this.assignments[agentId];
    if (stored) return stored;
    if (config.openai.enabled && config.openai.chips.includes(agentId)) return "openai";
    return defaultFreeAssignment(agentId) ?? "kado";
  }

  private effectiveAssignments(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const id of this.registry.agents.keys()) out[id] = this.effectiveAssignment(id);
    return out;
  }

  private resolveAssignment(agentId: string): ModelChoice {
    const raw = this.effectiveAssignment(agentId);
    if (raw === "openai" && config.openai.enabled) {
      return { provider: "openai", model: config.openai.model, label: `OpenAI · ${config.openai.model}` };
    }
    if (raw.startsWith("free:")) {
      const model = raw.slice(5).trim();
      if (model && config.free.enabled) {
        return { provider: "free", model, label: `free · ${model}` };
      }
    }
    return { provider: "kado", model: config.model, label: config.modelLabel };
  }

  private invokerFor(agentId: string): ChatInvoker {
    const choice = this.resolveAssignment(agentId);

    if (choice.provider === "free" && choice.model) {
      return (opts) => this.freePool.invoke({ ...opts, provider: "free", model: choice.model });
    }

    const governor = choice.provider === "openai" ? this.openaiGovernor : this.governor;
    return async (opts) => {
      await governor.acquire();
      let res: ChatResult | undefined;
      try {
        res = await chat({ ...opts, provider: choice.provider, model: choice.model });
      } finally {
        governor.release(res?.tokens ?? 0);
      }
      return res!;
    };
  }

  async setAgentModel(agentId: string, rawModel: string): Promise<{ ok: boolean; reason?: string }> {
    const id = agentId.trim().toLowerCase();
    if (!this.registry.agents.has(id)) return { ok: false, reason: `no such chip: ${id}` };

    let value = rawModel.trim();
    if (value === "kado") {
      // default
    } else if (value === "openai") {
      if (!config.openai.enabled) {
        return {
          ok: false,
          reason: "OpenAI provider is dormant — add OPENAI_API_KEY and OPENAI_MODEL to .env and restart",
        };
      }
    } else if (value.startsWith("free:")) {
      if (!config.free.enabled) return { ok: false, reason: "free pool is disabled (FREE_ENABLED=0)" };
      const model = value.slice(5).trim();
      if (!model) return { ok: false, reason: "missing free model id" };
      if (!config.free.models.includes(model)) {
        return { ok: false, reason: `unknown free model: ${model}` };
      }
      value = `free:${model}`;
    } else if (config.free.models.includes(value) && config.free.enabled) {
      value = `free:${value}`;
    } else {
      return { ok: false, reason: `unknown model assignment: ${rawModel}` };
    }

    this.assignments[id] = value;
    await writeJsonMap(config.dirs.agentModels, this.assignments);
    this.emitEvent({ type: "assignments", assignments: this.effectiveAssignments() });
    this.emitEvent({ type: "pcs", pcs: this.pcsView() });
    this.log("info", `${id} routed to ${this.resolveAssignment(id).label}`, id);
    return { ok: true };
  }

  async setSubagentModel(workerId: string, rawModel: string): Promise<{ ok: boolean; reason?: string }> {
    const id = workerId.trim().toLowerCase();
    const view = this.subViews.get(id);
    if (!view || !this.subagents.has(id)) return { ok: false, reason: `no such subagent: ${id}` };
    if (!config.free.enabled) return { ok: false, reason: "free pool is disabled (FREE_ENABLED=0)" };

    const model = rawModel.trim();
    if (!model || model.length > 140) return { ok: false, reason: "invalid model id" };
    if (!config.free.models.includes(model)) return { ok: false, reason: `unknown free model: ${model}` };

    view.model = model;
    const persisted: Record<string, string> = {};
    for (const worker of this.subViews.values()) persisted[worker.id] = worker.model;
    await writeJsonMap(config.dirs.subagentModels, persisted);
    this.emitEvent({ type: "subagent", subagent: { ...view }, pool: this.freePool.view() });
    this.log("info", `sub:${id} model set to ${model}`, `sub:${id}`);
    return { ok: true };
  }

  /* --------------------------- free subagents --------------------------- */

  private syncSubHub(emit = true): void {
    const view = this.agents.get("sub");
    if (!view) return;

    const workers = [...this.subViews.values()];
    const busy = workers.filter((worker) => worker.state === "busy");
    const latest = [...workers]
      .filter((worker) => worker.lastAt)
      .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0];

    const patch: Partial<AgentView> = {
      state: busy.length > 0 ? "busy" : workers.some((worker) => worker.state === "error") ? "error" : "idle",
      tokens: workers.reduce((sum, worker) => sum + worker.tokens, 0),
      requests: workers.reduce((sum, worker) => sum + worker.calls, 0),
      errors: workers.reduce((sum, worker) => sum + worker.errors, 0),
      task: busy.length > 0 ? `${busy.length} free worker${busy.length > 1 ? "s" : ""} running` : undefined,
      last: latest?.last,
    };

    Object.assign(view, patch);
    if (emit) this.emitEvent({ type: "agent", agent: { ...view } });
  }

  private emitSubagent(workerId: string, call?: SubagentCall): void {
    const view = this.subViews.get(workerId);
    if (!view) return;
    this.emitEvent({ type: "subagent", subagent: { ...view }, call, pool: this.freePool.view() });
    this.syncSubHub();
  }

  /**
   * Run one worker in the keyless free pool. Visible packets ride
   * caller → SUB → caller; nothing here touches the Kado PSU.
   */
  private async runSubagent(
    workerId: string,
    rawTask: string,
    by: string,
    caller = "cpu",
  ): Promise<{ ok: boolean; answer: string; tokens: number; reason?: string }> {
    const id = workerId.trim().toLowerCase();
    const worker = this.subagents.get(id);
    const view = this.subViews.get(id);
    if (!worker || !view) return { ok: false, answer: "", tokens: 0, reason: `unknown subagent: ${id}` };

    const task = rawTask.trim();
    if (!task) return { ok: false, answer: "", tokens: 0, reason: "empty subagent task" };
    if (!config.free.enabled) return { ok: false, answer: "", tokens: 0, reason: "free pool is disabled (FREE_ENABLED=0)" };

    const model = view.model;
    view.state = "busy";
    view.task = short(task, 180);
    this.emitSubagent(id);
    this.bus.send({ src: caller, dst: "sub", kind: "REQUEST", label: short(`${id}: ${task}`, 32) });

    const started = Date.now();
    try {
      const res = await this.freePool.complete({
        workerId: id,
        workerName: worker.name,
        model,
        system: worker.system,
        task,
      });
      const at = Date.now();
      view.calls += 1;
      view.tokens += res.tokens;
      view.state = "idle";
      view.task = undefined;
      view.last = short(res.text, 420);
      view.actualModel = res.actualModel;
      view.lastAt = at;
      view.lastMs = res.ms;

      const call: SubagentCall = {
        worker: id,
        workerName: worker.name,
        model,
        actualModel: res.actualModel,
        task: short(task, 400),
        answer: short(res.text, 1400),
        ok: true,
        tokens: res.tokens,
        ms: res.ms,
        by,
        at,
      };

      this.blackboard.set(`sub:${id}`, short(res.text, 700), `sub:${id}`);
      this.bus.send({
        src: "sub",
        dst: caller,
        kind: "RESPONSE",
        label: short(`${id} · ${res.tokens} tok`, 30),
        tokens: res.tokens,
      });
      this.log("info", `sub:${id} (${res.actualModel}) → ${short(res.text, 120)}`, `sub:${id}`);
      this.emitSubagent(id, call);
      return { ok: true, answer: res.text, tokens: res.tokens };
    } catch (error) {
      const reason = (error as Error).message;
      const at = Date.now();
      view.calls += 1;
      view.errors += 1;
      view.state = "error";
      view.task = undefined;
      view.last = reason;
      view.lastAt = at;
      view.lastMs = at - started;

      const call: SubagentCall = {
        worker: id,
        workerName: worker.name,
        model,
        task: short(task, 400),
        ok: false,
        tokens: 0,
        ms: at - started,
        by,
        at,
        error: reason,
      };

      this.bus.send({ src: "sub", dst: caller, kind: "INTERRUPT", label: "subagent fault" });
      this.log("warn", `sub:${id} failed: ${reason}`, `sub:${id}`);
      this.emitSubagent(id, call);
      return { ok: false, answer: "", tokens: 0, reason };
    }
  }

  /* ------------------------------ folders ------------------------------ */

  foldersView(): FolderView[] {
    return this.folderStore.list();
  }

  private emitFolders(): void {
    this.emitEvent({ type: "folders", folders: this.folderStore.list() });
  }

  async addFolder(
    rawPath: string,
  ): Promise<{ ok: boolean; folder?: FolderView; created?: boolean; reason?: string }> {
    const result = await this.folderStore.ensure(rawPath);
    if (!result.ok) return { ok: false, reason: result.reason };
    this.emitFolders();
    this.log(
      "info",
      `${result.created ? "created" : "selected"} build folder ${result.folder!.path}`,
    );
    return { ok: true, folder: result.folder, created: result.created };
  }

  async removeFolder(rawPath: string): Promise<{ ok: boolean; reason?: string }> {
    const removed = await this.folderStore.remove(rawPath);
    if (!removed) return { ok: false, reason: "folder is not in the saved list" };
    this.emitFolders();
    return { ok: true };
  }

  /* ------------------------------- chat ------------------------------- */

  private cloneThink(think: ThinkView): ThinkView {
    return {
      ...think,
      criteria: [...think.criteria],
      steps: think.steps.map((step) => ({ ...step })),
      ...(think.runs ? { runs: think.runs.map((run) => ({ ...run })) } : {}),
      ...(think.budget ? { budget: { ...think.budget } } : {}),
    };
  }

  private cloneConversation(conversation: ChatConversation): ChatConversation {
    return {
      ...conversation,
      messages: conversation.messages.map((message) => ({
        ...message,
        ...(message.files ? { files: [...message.files] } : {}),
        ...(message.think ? { think: this.cloneThink(message.think) } : {}),
      })),
    };
  }

  /**
   * Newest conversation first, deep-copied for snapshots and wire events.
   * With a folder argument: undefined = every chat, "" = only general chats,
   * a path = only that project's chats.
   */
  chatViews(folderFilter?: string): ChatConversation[] {
    const sorted = [...this.chats].sort((a, b) => b.updatedAt - a.updatedAt);
    const scoped =
      folderFilter === undefined
        ? sorted
        : folderFilter.trim() === ""
          ? sorted.filter((conversation) => !conversation.folder)
          : sorted.filter(
              (conversation) =>
                folderKey(conversation.folder) === folderKey(folderFilter),
            );
    return scoped.map((conversation) => this.cloneConversation(conversation));
  }

  private chatHistory(conversation: ChatConversation, maxMessages = 10): string {
    const recent = conversation.messages.slice(-maxMessages);
    if (recent.length === 0) return "";
    const lines = recent.map((message) => {
      const who = message.role === "user" ? "Operator" : "Board";
      const failed =
        message.status === "unverified"
          ? " (UNVERIFIED — not confirmed complete)"
          : message.status === "error" || message.status === "failed" || message.status === "blocked"
            ? " (failed)"
            : "";
      return `${who}${failed}: ${short(message.text, 700)}`;
    });
    let text = lines.join("\n");
    if (text.length > 5000) text = text.slice(text.length - 5000);
    return text;
  }

  private emitChat(conversation?: ChatConversation, message?: ChatMessage): void {
    this.emitEvent({
      type: "chat",
      chats: this.chatViews(),
      active: this.chatActive ? { ...this.chatActive } : null,
      conversation: conversation ? this.cloneConversation(conversation) : undefined,
      message: message ? { ...message } : undefined,
    });
  }

  private totalAgentTokens(): number {
    let total = 0;
    for (const agent of this.agents.values()) total += agent.tokens;
    return total;
  }

  /**
   * One operator prompt in a persistent local conversation. The whole board
   * answers it (BIOS → CPU → chips → synthesis), prior turns are handed to
   * BIOS and the blackboard as conversation context, and both the prompt and
   * the finished answer are appended to archive/chats.jsonl.
   *
   * With a build folder the same run gains scoped list/read/write file tools:
   * chips write real files into that folder and the reply lists what was written.
   */
  async chat(
    conversationId: string | undefined,
    rawMessage: string,
    rawFolder?: string,
    rawThinking?: boolean,
  ): Promise<{ ok: boolean; conversation?: ChatConversation; message?: ChatMessage; reason?: string }> {
    const text = rawMessage.trim();
    if (!text) return { ok: false, reason: "empty message" };
    if (!this.booted) return { ok: false, reason: "board is still booting" };
    if (this.busy) return { ok: false, reason: "bus busy — wait for the current run to finish" };

    const requestedId = (conversationId ?? "").trim();
    let conversation = requestedId
      ? this.chats.find((entry) => entry.id === requestedId)
      : undefined;
    if (requestedId && !conversation) {
      return { ok: false, reason: `no such conversation: ${requestedId}` };
    }

    // An explicit folder string (including "") sets/clears the build target;
    // omitting it keeps the conversation's current folder.
    const folderRaw =
      rawFolder !== undefined ? String(rawFolder).trim() : (conversation?.folder ?? "");
    let folder: FolderView | undefined;
    if (folderRaw) {
      const ensured = await this.folderStore.ensure(folderRaw);
      if (!ensured.ok) return { ok: false, reason: ensured.reason };
      folder = ensured.folder;
      this.emitFolders();
    }
    if (this.busy) return { ok: false, reason: "bus busy — wait for the current run to finish" };
    if (!this.booted) return { ok: false, reason: "board is still booting" };

    const history = conversation ? this.chatHistory(conversation) : "";
    const thinking =
      rawThinking !== undefined ? rawThinking : (conversation?.thinking ?? true);
    const thinkMode: ThinkMode = thinking ? "think" : "quick";
    const now = Date.now();
    if (!conversation) {
      conversation = {
        id: uid("chat"),
        title: short(text, 64),
        createdAt: now,
        updatedAt: now,
        ...(folder ? { folder: folder.path } : {}),
        thinking,
        messages: [],
      };
      this.chats.unshift(conversation);
    } else {
      if (folder) conversation.folder = folder.path;
      else delete conversation.folder;
      conversation.thinking = thinking;
    }
    const activeConversation = conversation;
    const scoped = folder ? new ScopedFolder(folder.path) : undefined;
    const userMessage: ChatMessage = {
      id: uid("msg"),
      role: "user",
      text,
      at: now,
      ...(folder ? { folder: folder.path } : {}),
    };
    activeConversation.messages.push(userMessage);
    activeConversation.updatedAt = now;

    const tokensBefore = this.totalAgentTokens();
    const goal: GoalView = {
      id: uid("goal"),
      text,
      status: "planning",
      round: 0,
      startedAt: now,
      think: {
        mode: thinkMode,
        attempts: 0,
        maxAttempts: thinking ? config.think.maxAttempts : 1,
        score: 0,
        criteria: [],
        steps: [],
      },
    };

    this.goal = goal;
    this.emitGoal(goal);
    this.setBusy(true);
    this.chatActive = {
      conversationId: activeConversation.id,
      goalId: goal.id,
      startedAt: now,
      ...(folder ? { folder: folder.path } : {}),
    };

    void this.chatStore.save(activeConversation);
    this.emitChat(activeConversation, userMessage);
    this.lastActivityAt = Date.now();
    this.activeConversationId = activeConversation.id;
    this.activeFolder = folder?.path;
    this.runCommands = 0;

    let reply!: ChatMessage;
    const done = this.execute(goal, history, scoped)
      .catch((error) => this.fail(goal, error))
      .then(async () => {
        const at = Date.now();
        const files = scoped?.files() ?? [];
        const wroteFiles = folder !== undefined && files.length > 0;
        const status: ChatStatus =
          goal.status === "done"
            ? "done"
            : goal.status === "blocked"
              ? "blocked"
              : goal.status === "failed" || goal.status === "error"
                ? "failed"
                : "unverified";
        const replyText = this.composeReply({
          goal,
          status,
          folderPath: folder?.path,
          files: wroteFiles ? files : [],
        });
        reply = {
          id: uid("msg"),
          role: "assistant",
          text: replyText,
          at,
          goalId: goal.id,
          status,
          elapsedMs: Math.max(0, at - goal.startedAt),
          tokens: Math.max(0, this.totalAgentTokens() - tokensBefore),
          cycles: goal.round,
          model: config.modelLabel,
          error: goal.error,
          ...(folder ? { folder: folder.path } : {}),
          ...(wroteFiles ? { files: [...files] } : {}),
          ...(goal.think ? { think: this.cloneThink(goal.think) } : {}),
        };
        activeConversation.messages.push(reply);
        activeConversation.updatedAt = at;
        this.chatActive = null;
        await this.chatStore.save(activeConversation);
        if (folder) {
          // Refresh file count, preview and last-used time for the folders section.
          await this.folderStore.ensure(folder.path).catch(() => undefined);
          this.emitFolders();
        }
        this.emitChat(activeConversation, reply);
      })
      .finally(() => {
        this.activeConversationId = undefined;
        this.activeFolder = undefined;
        this.setBusy(false);
        this.lastActivityAt = Date.now();
      });

    await done;
    return {
      ok: true,
      conversation: this.cloneConversation(activeConversation),
      message: {
        ...reply,
        ...(reply.files ? { files: [...reply.files] } : {}),
        ...(reply.think ? { think: this.cloneThink(reply.think) } : {}),
      },
    };
  }

  /**
   * Build the operator-facing reply. "done" leads with the verified answer;
   * every other status leads with what is missing, what actually ran and why
   * the loop stopped — never a raw "(no output)" or leaked chip monologue.
   */
  private composeReply(opts: {
    goal: GoalView;
    status: ChatStatus;
    folderPath?: string;
    files: string[];
  }): string {
    const { goal, status, folderPath, files } = opts;
    const think = goal.think;
    const rawResult = (goal.result ?? "").trim();
    const usable = rawResult.length > 0 && rawResult !== "(no output)";
    const runs = think?.runs ?? [];
    const runLines = runs.slice(-6).map((run) => {
      const tail =
        run.output && !run.ok ? `: ${short(run.output, 180)}` : "";
      return `- ${run.command} → exit ${run.exitCode ?? "none"}${run.ok ? "" : " (failed)"}${tail}`;
    });
    const filesLine =
      files.length > 0
        ? `Files written in ${folderPath}: ${files.join(", ")}`
        : folderPath
          ? `No files were written in ${folderPath} this run.`
          : "";

    if (status === "done") {
      const answer = usable
        ? rawResult
        : "The board verified the work against every criterion.";
      const extras: string[] = [];
      if (runLines.length > 0) extras.push(`Verified by running:\n${runLines.join("\n")}`);
      if (filesLine) extras.push(filesLine);
      return [answer, ...extras].join("\n\n");
    }

    if (status === "blocked") {
      return [
        "BLOCKED — the board needs something from you before it can continue.",
        think?.stopReason ? `Waiting on: ${think.stopReason}` : "",
        runLines.length ? `Ran so far:\n${runLines.join("\n")}` : "",
        filesLine,
      ]
        .filter(Boolean)
        .join("\n\n");
    }

    if (status === "failed") {
      return [
        `Board run failed: ${goal.error ?? "unknown error"}`,
        usable ? `Last result before the failure:\n${rawResult}` : "",
        runLines.length ? `Ran:\n${runLines.join("\n")}` : "",
        filesLine,
      ]
        .filter(Boolean)
        .join("\n\n");
    }

    // unverified
    const parts: string[] = [
      `UNVERIFIED — the critic did not confirm this is done (${think?.score ?? 0}/100).`,
    ];
    const gaps = think?.critique?.trim();
    if (gaps) parts.push(`What is still missing: ${gaps}`);
    if (think?.stopReason) parts.push(`Why the board stopped: ${think.stopReason}`);
    if (runLines.length > 0) {
      parts.push(`What actually ran:\n${runLines.join("\n")}`);
    } else if (folderPath) {
      parts.push("No command was run to verify the result.");
    }
    if (filesLine) parts.push(filesLine);
    if (usable) parts.push(`What the board had so far:\n${rawResult}`);
    parts.push(
      "Nothing here is confirmed complete. Send a narrower request, or grant what it asked for, and retry.",
    );
    return parts.join("\n\n");
  }

  /** Remember the Board Chat thinking toggle on a conversation. */
  async setChatThinking(
    conversationId: string,
    thinking: boolean,
  ): Promise<{ ok: boolean; conversation?: ChatConversation; reason?: string }> {
    const id = (conversationId ?? "").trim();
    const conversation = this.chats.find((entry) => entry.id === id);
    if (!conversation) return { ok: false, reason: `no such conversation: ${id}` };
    conversation.thinking = !!thinking;
    conversation.updatedAt = Date.now();
    await this.chatStore.save(conversation);
    this.emitChat(conversation);
    return { ok: true, conversation: this.cloneConversation(conversation) };
  }

  /* ------------------------------ goal ------------------------------ */

  submitGoal(text: string): { ok: boolean; reason?: string } {
    const trimmed = text.trim();
    if (!trimmed) return { ok: false, reason: "empty goal" };
    if (!this.booted) return { ok: false, reason: "board is still booting" };
    if (this.busy) return { ok: false, reason: "bus busy — a run is already in flight" };

    const goal: GoalView = {
      id: uid("goal"),
      text: trimmed,
      status: "planning",
      round: 0,
      startedAt: Date.now(),
      think: {
        mode: "think",
        attempts: 0,
        maxAttempts: config.think.maxAttempts,
        score: 0,
        criteria: [],
        steps: [],
      },
    };

    this.goal = goal;
    this.emitGoal(goal);
    this.setBusy(true);

    void this.execute(goal)
      .catch((error) => this.fail(goal, error))
      .finally(() => {
        this.setBusy(false);
      });

    return { ok: true };
  }

  private async execute(goal: GoalView, chatHistory?: string, folder?: ScopedFolder): Promise<void> {
    this.log("info", `operator goal: ${short(goal.text, 130)}`);
    this.blackboard.set("goal", goal.text, "operator");
    if (folder) {
      this.blackboard.set("build:folder", folder.root, "operator");
      this.log("info", `build folder armed: ${folder.root}`);
    } else if (this.blackboard.keys().includes("build:folder")) {
      this.blackboard.set("build:folder", "(none - normal chat)", "operator");
    }
    if (folder || this.blackboard.keys().includes("build:files")) {
      this.blackboard.set("build:files", "(none this run)", "operator");
    }
    if (chatHistory !== undefined) {
      this.blackboard.set(
        "chat:history",
        chatHistory || "(new conversation — no prior turns)",
        "operator",
      );
    } else if (this.blackboard.keys().includes("chat:history")) {
      this.blackboard.set("chat:history", "(none — standalone goal run)", "operator");
    }

    // Real on-disk snapshot of the project folder before anything is planned,
    // so "what is in the folder" is answered from disk, not guessed.
    if (folder) {
      try {
        const listing = await folder.tree({ depth: 3, limit: 160 });
        this.blackboard.set("chat:folder", `${folder.root}\n${listing}`, "operator");
      } catch (error) {
        this.blackboard.set("chat:folder", `${folder.root}\n(could not list: ${(error as Error).message})`, "operator");
      }
    } else if (this.blackboard.keys().includes("chat:folder")) {
      this.blackboard.set("chat:folder", "(no project folder selected for this run)", "operator");
    }
    this.runCommands = 0;
    this.runRunBudget = 0;

    const think: ThinkView =
      goal.think ?? {
        mode: "think",
        attempts: 0,
        maxAttempts: config.think.maxAttempts,
        score: 0,
        criteria: [],
        steps: [],
      };
    goal.think = think;
    const mode: ThinkMode = think.mode ?? "think";
    think.mode = mode;
    const maxAttempts = mode === "quick" ? 1 : Math.max(1, Math.min(config.think.maxAttempts, think.maxAttempts || config.think.maxAttempts));
    think.maxAttempts = maxAttempts;

    const step = (
      phase: ThinkPhase,
      title: string,
      detail?: string,
      extra?: { verdict?: "pass" | "fail"; score?: number; tokens?: number },
    ): void => {
      const entry: ThinkStep = {
        n: think.steps.length + 1,
        phase,
        title,
        ...(detail ? { detail: short(detail, 420) } : {}),
        ...(extra ?? {}),
        at: Date.now(),
      };
      think.steps.push(entry);
      if (think.steps.length > 80) think.steps.splice(0, think.steps.length - 80);
      this.emitGoal(goal);
    };

    await this.bus.deliver({
      src: "nic",
      dst: "cpu",
      kind: "REQUEST",
      label: short(goal.text, 34),
    });

    step("plan", "Decomposing the goal", "BIOS is mapping the goal onto the board and writing success criteria");
    const decomposed = await this.decompose(goal, chatHistory, folder);
    const queue = decomposed.queue;
    think.criteria = decomposed.criteria;
    if (queue.length === 0) {
      this.fail(goal, new Error("BIOS produced no dispatchable tasks"));
      return;
    }
    step(
      "plan",
      "Goal mapped onto the board",
      `${queue.length} unit(s) · criteria: ${decomposed.criteria.join(" | ")}`,
    );

    this.log(
      "bus",
      `task graph: ${queue.map((item) => `${item.agent}:${item.title}`).join(" | ")}`,
      "bios",
    );

    let notes: string[] = [];
    let researchCalls = 0;
    let pendingResult = "";
    const researchWorthy = needsResearchFor(goal.text);
    let stopReason = "";
    const scores: number[] = [];
    let prevGapKey = "";
    let seenRuns = 0;
    const runTokenBase = this.totalAgentTokens();
    const budgetLimit = configExtra.run.tokenBudget;
    const elapsedMs = (): number => Math.max(0, Date.now() - goal.startedAt);

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      think.attempts = attempt;
      goal.round = attempt;
      goal.status = "running";
      this.emitGoal(goal);
      this.log("info", `thinking attempt ${attempt}/${maxAttempts}`);

      const spentSoFar = Math.max(0, this.totalAgentTokens() - runTokenBase);
      think.budget = { tokens: spentSoFar, limit: budgetLimit };
      if (attempt > 1 && spentSoFar > budgetLimit) {
        stopReason = `per-run token budget spent (${Math.round(spentSoFar / 1000)}k of ${Math.round(budgetLimit / 1000)}k)`;
        break;
      }
      if (attempt > 1 && elapsedMs() > configExtra.run.maxMs) {
        stopReason = `per-run time cap reached (${Math.round(configExtra.run.maxMs / 1000)}s)`;
        break;
      }

      if (attempt > 1) {
        step(
          "retry",
          `Retry ${attempt}/${maxAttempts}: back to work on the critic's gaps`,
          think.critique ?? "the previous attempt was not verified yet",
        );
      }

      const retryNeedsResearch =
        attempt > 1 &&
        /current|latest|recent|up.to.date|verify|check|source|sources|search|look ?up|today|price|live|docs?/i.test(
          `${think.critique ?? ""} ${goal.text}`,
        );
      const wantsResearch =
        mode === "think" &&
        config.think.research &&
        researchCalls < config.think.researchCallsPerRun &&
        (attempt === 1 ? researchWorthy : researchWorthy || retryNeedsResearch);

      if (wantsResearch) {
        researchCalls += 1;
        const query =
          attempt === 1
            ? goal.text
            : `${goal.text} — verify current public facts that close these gaps: ${think.critique ?? "unverified details"}`;
        const researchBefore = this.totalAgentTokens();
        step("research", `Researching current facts (attempt ${attempt})`, short(query, 200));
        try {
          const answer = await this.research(goal, query, attempt);
          const entry = think.steps[think.steps.length - 1];
          if (entry) {
            entry.detail = short(answer, 500);
            entry.tokens = Math.max(0, this.totalAgentTokens() - researchBefore);
          }
          this.emitGoal(goal);
        } catch (error) {
          const entry = think.steps[think.steps.length - 1];
          if (entry) {
            entry.verdict = "fail";
            entry.detail = `research failed: ${(error as Error).message}`;
          }
          this.log("warn", `research step failed: ${(error as Error).message}`, "nic");
          this.emitGoal(goal);
        }
      }

      const next = await this.plan(attempt, queue, folder);
      step(
        "plan",
        `Attempt ${attempt}: plan ${next.length} unit(s)`,
        next.map((item) => `${item.agent}: ${item.title}`).join(" · "),
      );

      const tokensBefore = this.totalAgentTokens();
      await Promise.all(next.map((item) => this.dispatch(item, attempt, folder)));
      const spent = Math.max(0, this.totalAgentTokens() - tokensBefore);
      step(
        "act",
        `Attempt ${attempt}: ${next.length} unit(s) ran`,
        next.map((item) => `${item.agent}: ${short(item.title, 48)}`).join(" · "),
        { tokens: spent },
      );
      const runs = think.runs ?? [];
      if (runs.length > seenRuns) {
        const fresh = runs.slice(seenRuns);
        seenRuns = runs.length;
        step(
          "verify",
          `Ran ${fresh.length} command${fresh.length === 1 ? "" : "s"}`,
          fresh
            .map((run) => `${run.command} → exit ${run.exitCode ?? "none"}${run.ok ? "" : " (failed)"}`)
            .join(" · "),
          { verdict: fresh.every((run) => run.ok) ? "pass" : "fail" },
        );
      }
      this.blackboard.set("think:attempt", String(attempt), "cpu");
      notes = this.blackboard.notes();

      const verdict = await this.critique(attempt, notes, think.criteria, folder);
      think.score = verdict.score;
      if (!verdict.pass) think.critique = verdict.critique;
      step(
        "critique",
        verdict.pass
          ? `Critic passed (${verdict.score}/100)`
          : `Critic: not done yet (${verdict.score}/100)`,
        verdict.pass
          ? verdict.result || "all criteria met"
          : [verdict.critique, ...verdict.gaps].filter(Boolean).join(" · "),
        { verdict: verdict.pass ? "pass" : "fail", score: verdict.score },
      );

      if (verdict.pass) {
        pendingResult = verdict.result;
        if (queue.every((item) => item.done)) {
          goal.status = "done";
          goal.result = verdict.result;
          think.verified = true;
          think.attempts = attempt;
          think.budget = {
            tokens: Math.max(0, this.totalAgentTokens() - runTokenBase),
            limit: budgetLimit,
          };
          delete think.critique;
          delete think.stopReason;
          step("done", "Goal verified", short(verdict.result, 240), {
            verdict: "pass",
            score: verdict.score,
          });
          this.emitGoal(goal);
          this.bus.send({ src: "cpu", dst: "nic", kind: "RESPONSE", label: "result out" });
          this.log("info", `goal verified after ${attempt} attempt(s): ${short(verdict.result, 150)}`);
          return;
        }
        // The critic is satisfied, but queued units remain: dispatch them next attempt.
        continue;
      }

      if (attempt >= maxAttempts) {
        stopReason = `attempt budget exhausted (${attempt}/${maxAttempts})`;
        break;
      }

      // The same gap twice means retrying cannot close it: report a capability
      // gap instead of burning the rest of the budget on identical retries.
      const gapKey = (verdict.gaps.length > 0 ? verdict.gaps : [verdict.critique])
        .join(" ")
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 220);
      if (gapKey && gapKey === prevGapKey) {
        stopReason = `the same gap survived two attempts: ${short(
          verdict.gaps[0] ?? verdict.critique ?? "unresolved",
          140,
        )} — likely a missing capability, not a wording problem`;
        break;
      }
      prevGapKey = gapKey;

      const prevBest = scores.length > 0 ? Math.max(...scores) : 0;
      scores.push(think.score);
      if (attempt >= 2 && think.score < prevBest + configExtra.run.stallDelta) {
        stopReason = `critic score stalled (${prevBest} → ${think.score}, needs +${configExtra.run.stallDelta})`;
        break;
      }

      // Refine: fold the critic's gaps into remaining briefs and add retry units.
      const gaps =
        verdict.gaps.length > 0
          ? verdict.gaps
          : [verdict.critique || "the goal is not yet satisfied"];
      for (const item of queue.filter((entry) => !entry.done)) {
        item.brief = refineBrief(item.brief, gaps, attempt);
      }
      const fresh: QueueItem[] = [];
      for (const [index, entry] of verdict.next.entries()) {
        if (!this.registry.agents.has(entry.agent)) continue;
        fresh.push({
          id: `retry${attempt}-${index + 1}`,
          title: short(entry.title || entry.brief, 60),
          agent: entry.agent,
          brief: refineBrief(entry.brief || entry.title, gaps, attempt),
          done: false,
        });
      }
      if (fresh.length === 0 && queue.every((entry) => entry.done)) {
        const retry = await this.retryBrief(goal, gaps, notes, attempt);
        fresh.push({
          id: `retry${attempt}`,
          title: short(retry.title || "Close critic gaps", 60),
          agent: this.registry.agents.has(retry.agent) ? retry.agent : "cpu",
          brief: refineBrief(retry.brief, gaps, attempt),
          done: false,
        });
      }
      if (fresh.length > 0) {
        step(
          "refine",
          `Refining for attempt ${attempt + 1}`,
          fresh.map((item) => `${item.agent}: ${short(item.brief, 140)}`).join(" · "),
        );
        queue.push(...fresh);
      } else if (queue.every((entry) => entry.done)) {
        break;
      }
    }

    // The budget ran out (or a guard stopped the loop) without a passing critic:
    // report the run honestly as unverified instead of claiming "done".
    goal.status = "unverified";
    think.verified = false;
    think.stopReason =
      stopReason ||
      (mode === "quick"
        ? "quick mode makes one pass and the critic did not pass it"
        : "the critic did not pass the goal");
    think.budget = {
      tokens: Math.max(0, this.totalAgentTokens() - runTokenBase),
      limit: budgetLimit,
    };
    goal.result = pendingResult;
    step(
      "stop",
      mode === "quick" ? "Quick mode — not verified" : "Not verified",
      short(think.stopReason, 240),
      {
        verdict: "fail",
        score: think.score,
      },
    );
    this.emitGoal(goal);
    this.log(
      "warn",
      `goal NOT verified (critic ${think.score}/100 after ${think.attempts}/${maxAttempts} attempt(s)): ${short(think.stopReason, 140)}`,
    );
  }

  /**
   * One live research step through the NIC (Kado web lookup). Public sources
   * only; the prompt explicitly forbids credential collection or signup bots.
   */
  private async research(goal: GoalView, query: string, attempt: number): Promise<string> {
    const nic = this.registry.agents.get("nic");
    if (!nic) throw new Error("NIC agent missing");
    this.setAgent("nic", { state: "busy", task: "research current public facts" });
    this.bus.send({ src: "cpu", dst: "nic", kind: "REQUEST", label: "research" });
    try {
      const res = await this.call({
        agent: "nic",
        purpose: "research",
        system: nic.system,
        user: [
          `THINKING ATTEMPT ${attempt} of ${config.think.maxAttempts}`,
          "",
          "RESEARCH REQUEST",
          query,
          "",
          "OPERATOR GOAL",
          goal.text,
          "",
          "Use public web lookup for current facts. Only public, legitimate sources: never collect, reuse or expose credentials or leaked keys, and never automate account signups. Name your sources briefly where you can.",
          "",
          "BLACKBOARD",
          this.blackboard.digest(1800),
        ].join("\n"),
        meta: { attempt, goal: goal.text, research: true },
        maxTokens: 800,
        web: true,
      });
      this.blackboard.set(`research:a${attempt}`, short(res.text, 3500), "nic");
      this.blackboard.set("research", short(res.text, 3500), "nic");
      const view = this.agents.get("nic");
      if (view) {
        view.tokens += res.tokens;
        view.requests += 1;
      }
      this.bus.send({
        src: "nic",
        dst: "cpu",
        kind: "RESPONSE",
        label: `${res.tokens} tok`,
        tokens: res.tokens,
      });
      this.setAgent("nic", {
        state: "idle",
        task: undefined,
        last: short(res.text, 200),
      });
      this.log("info", `nic research → ${short(res.text, 140)}`, "nic");
      return res.text;
    } catch (error) {
      const view = this.agents.get("nic");
      if (view) view.errors += 1;
      this.setAgent("nic", {
        state: "error",
        task: undefined,
        last: (error as Error).message,
      });
      throw error;
    }
  }

  /** Ask CPU0 for one focused retry unit when the critic left no concrete next step. */
  private async retryBrief(
    goal: GoalView,
    gaps: string[],
    notes: string[],
    attempt: number,
  ): Promise<{ title: string; agent: string; brief: string }> {
    const fallback = {
      title: "Close critic gaps",
      agent: "cpu",
      brief: `Close these gaps against the goal "${goal.text}": ${gaps.join("; ")}`,
    };
    const cpu = this.registry.agents.get("cpu");
    if (!cpu) return fallback;
    this.setAgent("cpu", { state: "busy", task: `attempt ${attempt} critique` });
    try {
      const res = await this.call({
        agent: "cpu",
        purpose: "plan",
        system: cpu.system,
        user: [
          `ATTEMPT ${attempt} of ${config.think.maxAttempts} — the critic did not accept the work.`,
          "",
          "OPERATOR GOAL",
          goal.text,
          "",
          "CRITIC GAPS",
          gaps.map((gap, index) => `${index + 1}. ${gap}`).join("\n"),
          "",
          "RECENT EVIDENCE",
          notes.slice(-4).join("\n").slice(0, 1500),
          "",
          'Choose the one chip and write one refined unit brief that closes the gaps. Return JSON: {"next":[{"agent":"...","title":"...","brief":"..."}]}',
        ].join("\n"),
        meta: { retry: true, gaps, attempt, goal: goal.text },
        maxTokens: 500,
      });
      const parsed = parseJson<{ next?: { agent?: string; title?: string; brief?: string }[] }>(res.text);
      const pick = Array.isArray(parsed?.next) ? parsed!.next[0] : undefined;
      if (pick?.brief) {
        return {
          title: String(pick.title ?? "Close critic gaps"),
          agent: String(pick.agent ?? "cpu").trim().toLowerCase(),
          brief: String(pick.brief),
        };
      }
    } finally {
      this.setAgent("cpu", { state: "idle", task: undefined });
    }
    return fallback;
  }

  private fail(goal: GoalView, error: unknown): void {
    goal.status = "failed";
    goal.error = (error as Error).message;
    if (goal.think) {
      goal.think.verified = false;
      goal.think.stopReason = (error as Error).message;
    }
    this.emitGoal(goal);

    if (error instanceof BudgetError) {
      this.log("warn", `PSU refused work: ${error.message}`);
    } else if (error instanceof LlmError) {
      this.log("error", `gateway: ${error.message}`);
    } else {
      this.log("error", `run failed: ${(error as Error).message}`);
    }
  }

  /* --------------------------- reasoning --------------------------- */

  private async decompose(
    goal: GoalView,
    chatHistory?: string,
    folder?: ScopedFolder,
  ): Promise<{ queue: QueueItem[]; criteria: string[] }> {
    const bios = this.registry.agents.get("bios");
    if (!bios) throw new Error("BIOS agent missing");

    this.setAgent("bios", { state: "busy", task: "decompose goal" });
    this.setAgent("cpu", { state: "busy", task: "awaiting task graph" });
    await this.bus.deliver({ src: "bios", dst: "cpu", kind: "REQUEST", label: "handoff" });

    const roster = [...this.registry.agents.values()]
      .map((agent) => `${agent.id} — ${agent.name}: ${agent.role}`)
      .join("\n");

    const res = await this.call({
      agent: "bios",
      purpose: "bios",
      system: bios.system,
      user: [
        `OPERATOR GOAL`,
        goal.text,
        "",
        "BOARD ROSTER",
        roster,
        ...(chatHistory
          ? [
              "",
              "CONVERSATION SO FAR (use this context for follow-ups; do not repeat old answers unless asked):",
              chatHistory,
            ]
          : []),
        ...(folder
          ? [
              "",
              "ACTIVE BUILD FOLDER",
              "This is a folder run. For a build or edit request, assign 1–3 units that write complete working files with write_file, with one owner per file. For a small project prefer one implementation unit to keep its files consistent. Follow-up edits should inspect the existing files first. For questions about the project, inspect and answer without editing.",
              "",
              "PROJECT FILES ON DISK (snapshot taken before this run)",
              short(this.blackboard.get("chat:folder") ?? "(folder listing unavailable)", 1400),
              "Answer 'what is in the folder' from this snapshot; never say the folder is empty unless it says so. A TEST BENCH is available to units in folder runs: the run tool executes node, npm install/run/test, python and read-only git so the board can actually verify its work.",
            ]
          : []),
        "",
        "Also write 1-5 concrete, testable success criteria in `criteria` — what must be true for a strict critic to accept the goal as actually achieved. Include real verification (evidence/sources/files) where the goal needs it. When code or a script is requested, include a criterion that it actually runs (checked with the run tool) and produces the promised output; when a list or fact is requested, include that the reply itself contains it.",
        "Return the task graph as JSON: {\"summary\":\"...\",\"criteria\":[\"...\"],\"tasks\":[{\"id\":\"t1\",\"title\":\"...\",\"agent\":\"...\",\"brief\":\"...\"}]}.",
      ].join("\n"),
      meta: { goal: goal.text, folder: !!folder },
      maxTokens: 700,
    });

    this.setAgent("bios", { state: "idle", task: undefined });
    this.setAgent("cpu", { state: "idle", task: undefined });

    const parsed = parseJson<{ summary?: string; tasks?: any[]; criteria?: unknown }>(res.text);
    const tasks = Array.isArray(parsed?.tasks) ? parsed!.tasks : [];

    const queue: QueueItem[] = [];
    for (const [index, task] of tasks.entries()) {
      const agent = String(task?.agent ?? "").trim();
      if (!this.registry.agents.has(agent)) continue;
      queue.push({
        id: String(task?.id ?? `t${index + 1}`),
        title: String(task?.title ?? `unit ${index + 1}`),
        agent,
        brief: String(task?.brief ?? task?.title ?? "advance the goal"),
        done: false,
      });
    }

    let criteria = Array.isArray(parsed?.criteria)
      ? parsed!.criteria
          .map((entry) => String(entry ?? "").replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .slice(0, 6)
      : [];
    if (criteria.length === 0) {
      criteria = [
        `The answer or result directly satisfies: ${short(goal.text, 140)}`,
        ...(folder
          ? ["If files were requested, they exist in the active build folder and the reply explains how to open or run them"]
          : ["Supporting evidence is verified rather than assumed"]),
      ];
    }

    if (parsed?.summary) this.blackboard.set("bios:summary", String(parsed.summary), "bios");
    this.blackboard.set("bios:criteria", criteria.join(" | "), "bios");

    return { queue, criteria };
  }

  private async plan(round: number, queue: QueueItem[], folder?: ScopedFolder): Promise<QueueItem[]> {
    const remaining = queue.filter((item) => !item.done);
    if (remaining.length === 0) return [];

    const cpu = this.registry.agents.get("cpu");
    if (!cpu) return remaining.slice(0, 2);

    this.setAgent("cpu", { state: "busy", task: `cycle ${round} planning` });

    const res = await this.call({
      agent: "cpu",
      purpose: "plan",
      system: cpu.system,
      user: [
        `ATTEMPT ${round} of ${config.think.maxAttempts}`,
        "",
        "QUEUE",
        remaining.map((item) => `- ${item.id} → ${item.agent}: ${item.title}${item.done === false && item.id.startsWith("retry") ? `\n  refined brief: ${item.brief}` : ""}`).join("\n"),
        "",
        "BLACKBOARD",
        this.blackboard.digest(2000),
        "",
        "Pick the one or two units to dispatch this attempt. Retry units marked retry* should be prioritised. Return JSON {\"next\":[{\"id\":\"...\",\"agent\":\"...\",\"brief\":\"...\"}]}.",
      ].join("\n"),
      meta: { remaining, round },
      maxTokens: 600,
    });

    this.setAgent("cpu", { state: "idle", task: undefined });

    const parsed = parseJson<{ next?: { id?: string; agent?: string; brief?: string }[] }>(res.text);
    const picks = Array.isArray(parsed?.next) ? parsed!.next : [];

    const chosen: QueueItem[] = [];
    for (const pick of picks) {
      const byId = pick?.id ? remaining.find((item) => item.id === pick.id) : undefined;
      const byAgent = pick?.agent
        ? remaining.find((item) => item.agent === pick.agent)
        : undefined;
      const item = byId ?? byAgent;
      if (!item || chosen.includes(item)) continue;
      if (!folder && typeof pick?.brief === "string" && pick.brief.trim()) item.brief = pick.brief.trim();
      chosen.push(item);
    }

    if (chosen.length === 0) chosen.push(...remaining.slice(0, 2));
    return chosen.slice(0, 2);
  }

  /**
   * Critic step of the thinking loop. CPU0 judges the evidence against the
   * goal and BIOS criteria, scores it, names concrete gaps and proposes
   * refined follow-up units when the bar is not met.
   */
  private async critique(
    attempt: number,
    notes: string[],
    criteria: string[],
    folder?: ScopedFolder,
  ): Promise<{
    pass: boolean;
    score: number;
    result: string;
    critique: string;
    gaps: string[];
    next: { agent: string; title: string; brief: string }[];
  }> {
    const cpu = this.registry.agents.get("cpu");
    if (!cpu) {
      const pass = notes.length > 0;
      return {
        pass,
        score: pass ? 70 : 0,
        result: notes.slice(-1)[0] ?? "",
        critique: pass ? "" : "no CPU to judge the work",
        gaps: [],
        next: [],
      };
    }

    this.setAgent("cpu", { state: "busy", task: `attempt ${attempt} critique` });
    const written = folder?.files() ?? [];
    const passScore = config.think.passScore;
    const runs = this.goal?.think?.runs ?? [];

    const res = await this.call({
      agent: "cpu",
      purpose: "critic",
      system: cpu.system,
      user: [
        `THINKING ATTEMPT ${attempt} of ${config.think.maxAttempts}`,
        "",
        "OPERATOR GOAL",
        this.goal?.text ?? "(unknown)",
        "",
        "SUCCESS CRITERIA (from BIOS)",
        criteria.length > 0 ? criteria.map((entry, index) => `${index + 1}. ${entry}`).join("\n") : "(none supplied)",
        "",
        ...(folder
          ? [
              "ACTIVE BUILD FOLDER",
              "FILES WRITTEN INTO THE FOLDER THIS RUN",
              written.length > 0 ? written.join(", ") : "(none yet)",
              "FILES ON DISK (snapshot taken before this run)",
              short(this.blackboard.get("chat:folder") ?? "(unavailable)", 1000),
              "Use these lists as the record of what exists. Describe what changed and how to open or run it. Do not claim files were written or tested if they were not.",
              "",
            ]
          : []),
        "COMMANDS ACTUALLY RUN FOR THIS GOAL (TEST BENCH EVIDENCE)",
        runs.length > 0
          ? runs
              .slice(-8)
              .map(
                (run) =>
                  `${run.command} → exit ${run.exitCode ?? "none"}${run.ok ? "" : " (FAILED)"}${run.timedOut ? " (timed out)" : ""}${
                    run.output ? `: ${short(run.output, 260)}` : ""
                  }`,
              )
              .join("\n")
          : "(no command was run — if a criterion needs execution output, fail it and say the run tool was not used)",
        "",
        "RECENT WORK NOTES",
        notes.slice(-6).join("\n").slice(0, 1800) || "(no notes yet)",
        "",
        "BLACKBOARD",
        this.blackboard.digest(2400),
        "",
        `Act as a strict but fair critic. Score how completely the work satisfies the goal and criteria (0-100). Only pass at ${passScore}+ with real evidence: a criterion that requires running or checking something is met only when COMMANDS ACTUALLY RUN shows a successful run, and a criterion that asks for a list or answer is met only when that answer is present in the work or research notes. Never pass on claims alone. If the missing thing cannot be obtained with the tools available, name it plainly as a blocker instead of asking for it again. When passing, write the operator's final answer in result: lead with the actual answer (the list, the facts, the outcome), then how to open or run it.`,
        'Return JSON: {"pass":true|false,"score":0-100,"result":"clean final answer for the operator when passing, otherwise empty","gaps":["concrete missing thing"],"next":[{"agent":"chip id","title":"short","brief":"refined unit brief"}]}',
      ].join("\n"),
      meta: {
        attempt,
        notes,
        criteria,
        passScore,
        ...(folder ? { folder: true, buildFiles: written } : {}),
      },
      maxTokens: 700,
    });

    this.setAgent("cpu", { state: "idle", task: undefined });

    const parsed = parseJson<{
      pass?: boolean;
      score?: number;
      result?: string;
      gaps?: unknown;
      next?: unknown;
    }>(res.text);

    if (!parsed || typeof parsed.pass !== "boolean") {
      return {
        pass: false,
        score: 0,
        result: "",
        critique: "critic returned an unreadable verdict",
        gaps: ["the board could not verify the goal — restate the result against the criteria"],
        next: [],
      };
    }

    const score = Math.max(0, Math.min(100, Math.round(Number(parsed.score ?? (parsed.pass ? 100 : 0)))));
    const gaps = Array.isArray(parsed.gaps)
      ? parsed.gaps
          .map((entry) => String(entry ?? "").replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .slice(0, 5)
      : [];
    const next = Array.isArray(parsed.next)
      ? parsed.next
          .map((entry: any) => ({
            agent: String(entry?.agent ?? "").trim().toLowerCase(),
            title: String(entry?.title ?? "").trim(),
            brief: String(entry?.brief ?? "").trim(),
          }))
          .filter((entry) => entry.brief || entry.title)
          .slice(0, 2)
      : [];
    const pass = parsed.pass === true && score >= passScore;
    return {
      pass,
      score,
      result: String(parsed.result ?? "").trim() || notes.slice(-1)[0] || "",
      critique: pass ? "" : gaps.join("; ") || `score ${score} is below the pass bar (${passScore})`,
      gaps,
      next,
    };
  }

  /** Live board telemetry prepended to a chip's blackboard slice. */
  private contextSlice(limit: number): string {
    const rail = this.governor.view();
    const pool = this.freePool.view();
    return [
      `TELEMETRY (live): psu rail ${rail.status} · ${rail.rpm}/${rail.limitRpm} rpm · ${rail.active}/${rail.limitActive} active · ${rail.requestsToday}/${rail.requestBudget} requests today · ${rail.tokensToday}/${rail.tokenBudget} tokens today · free pool ${pool.requestsHour}/${pool.limitHour} this hour · tick ${this.tick}`,
      `BOARD: free PCIe lane${this.board.freeSlots.length === 1 ? "" : "s"} ${this.board.freeSlots.join(", ") || "none"} · peripherals ${this.board.peripherals.map((p) => `${p.id}@${p.slot}`).join(", ") || "none"} · NVMe archive ${this.archive.view().total} entries`,
      "BLACKBOARD:",
      this.blackboard.digest(limit),
    ].join("\n");
  }

  private async call(opts: {
    agent: string;
    purpose: "bios" | "plan" | "critic" | "research" | "brief";
    system: string;
    user: string;
    meta: Record<string, any>;
    maxTokens: number;
    web?: boolean;
  }): Promise<ChatResult> {
    const invoke = this.invokerFor(opts.agent);
    return invoke({
      purpose: opts.purpose,
      json: opts.purpose === "research" ? false : true,
      maxTokens: opts.maxTokens,
      temperature: 0.4,
      ...(opts.web ? { web: true } : {}),
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: opts.user },
      ],
      meta: opts.meta,
    });
  }

  /* ------------------------- autonomy + self ------------------------- */

  permissionsView(): PermissionView[] {
    return this.permissions.view();
  }

  async setPermissions(
    scope: string,
    patch: Partial<Pick<PermissionView, "exec" | "install" | "network" | "scripts">>,
  ): Promise<PermissionView[]> {
    this.lastActivityAt = Date.now();
    return this.permissions.setGrant(scope, patch);
  }

  async resolveCapability(
    id: string,
    decision: "allow" | "deny",
    scope: "once" | "project" = "once",
    answer?: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    this.lastActivityAt = Date.now();
    const result = await this.permissions.resolveRequest(id, decision, scope, answer);
    if (result.ok) {
      this.log(
        "info",
        `operator ${decision === "allow" ? "approved" : "denied"} capability request${scope === "project" ? " for this project" : ""}`,
      );
    }
    return result;
  }

  /**
   * Refine a raw prompt into an editable Brief (goal, deliverable, constraints,
   * acceptance tests, non-goals) without running the board loop.
   */
  async refinePrompt(
    raw: string,
    rawFolder?: string,
  ): Promise<{ ok: boolean; brief?: string; policy?: string; questions?: string[]; reason?: string }> {
    const text = raw.trim();
    if (!text) return { ok: false, reason: "empty message" };
    if (!this.booted) return { ok: false, reason: "board is still booting" };
    if (this.busy) return { ok: false, reason: "bus busy — wait for the current run" };
    let folderPath: string | undefined;
    if (rawFolder && rawFolder.trim()) {
      const known = this.folderStore
        .list()
        .find((entry) => folderKey(entry.path) === folderKey(rawFolder));
      folderPath = known?.path ?? rawFolder.trim();
    }
    // Deterministic policy precheck, independent of the model.
    const policy = /\b(leak(ed)?|stolen|shared|free)\b.{0,40}\b(api )?keys?\b|\bapi keys?\b.{0,30}\b(without|no) (login|signup|account)\b|\bscrape\b.{0,20}\bkeys?\b/i.test(
      text,
    )
      ? "CadoBoard only collects keyless or free-tier public APIs (and official free models). It never collects leaked/shared keys or automates signups; any key you choose to use is added to .env by you."
      : "";
    this.lastActivityAt = Date.now();
    try {
      const res = await this.call({
        agent: "cpu",
        purpose: "brief",
        system:
          "You rewrite an operator request into a tight, testable brief. Do not execute anything. Reply with JSON only.",
        user: [
          "RAW REQUEST",
          text,
          "",
          ...(folderPath ? ["PROJECT FOLDER", folderPath, ""] : []),
          "Rewrite it as: Goal (one line), Deliverable (what must exist or be answered), Constraints, Acceptance tests (how the board can verify it), Non-goals. Keep the operator's intent; do not add features they did not ask for. Flag anything that cannot be verified or is not allowed.",
          ...(policy ? [`POLICY NOTE TO INCLUDE: ${policy}`] : []),
          'Return JSON: {"brief":"multi-line plain text","questions":["optional clarifying question"],"policy":"optional policy note"}',
        ].join("\n"),
        meta: { text, folder: !!folderPath, raw },
        maxTokens: 420,
      });
      const parsed = parseJson<{ brief?: string; questions?: unknown; policy?: unknown }>(res.text);
      const briefText = String(parsed?.brief ?? "").trim() || text;
      const questions = Array.isArray(parsed?.questions)
        ? parsed!.questions.map((entry) => String(entry)).filter(Boolean).slice(0, 3)
        : [];
      const policyNote = (policy || String(parsed?.policy ?? "").trim()).slice(0, 600);
      return {
        ok: true,
        brief: briefText.slice(0, 2000),
        ...(policyNote ? { policy: policyNote } : {}),
        questions,
      };
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
  }

  /* ------------------------- autonomy: bench, grants ------------------------- */

  /** Direct bench call for the loopback-only /api/bench/run verification endpoint. */
  async benchRunDirect(input: {
    cmd: string;
    args?: string[];
    folder?: string;
    cwd?: string;
    timeoutMs?: number;
    net?: boolean;
  }): Promise<{
    ok: boolean;
    blocked?: string;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    ms: number;
    command: string;
    cwd: string;
    timedOut?: boolean;
  }> {
    const raw = String(input.folder ?? "").trim();
    if (!raw) {
      return {
        ok: false,
        blocked: "folder is required",
        exitCode: null,
        stdout: "",
        stderr: "",
        ms: 0,
        command: String(input.cmd ?? ""),
        cwd: "",
      };
    }
    const { resolve } = await import("node:path");
    const { existsSync } = await import("node:fs");
    const root = resolve(raw);
    if (!existsSync(root)) {
      return {
        ok: false,
        blocked: "folder does not exist",
        exitCode: null,
        stdout: "",
        stderr: "",
        ms: 0,
        command: String(input.cmd ?? ""),
        cwd: root,
      };
    }
    const grants = this.permissions.grantFor(root);
    const result = await runCommand(
      {
        cmd: String(input.cmd ?? ""),
        args: Array.isArray(input.args) ? input.args.map(String) : [],
        ...(input.cwd ? { cwd: String(input.cwd) } : {}),
        ...(Number(input.timeoutMs) > 0 ? { timeoutMs: Number(input.timeoutMs) } : {}),
        ...(input.net ? { net: true } : {}),
        agent: "operator",
      },
      root,
      grants,
    );
    await this.permissions.audit({
      action: result.blocked ? "bench.blocked" : "bench.run",
      agent: "operator",
      command: result.command,
      cwd: result.cwd,
      exitCode: result.exitCode,
      ms: result.ms,
      ok: result.ok,
      ...(result.blocked ? { note: result.blocked } : {}),
    });
   this.lastActivityAt = Date.now();
    return {
      ok: result.ok,
      ...(result.blocked ? { blocked: result.blocked } : {}),
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      ms: result.ms,
      command: result.command,
      cwd: result.cwd,
      ...(result.timedOut ? { timedOut: true } : {}),
    };
  }

  /* ------------------------- self-improvement ------------------------- */

  private selfDayKey(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private rollSelfCounters(): void {
    const key = this.selfDayKey();
    if (this.selfRunsKey !== key) {
      this.selfRunsKey = key;
      this.selfRunsDay = 0;
    }
    if (this.selfTokensKey !== key) {
      this.selfTokensKey = key;
      this.selfTokensToday = 0;
    }
  }

  selfView(): SelfView {
    this.rollSelfCounters();
    return {
      enabled: configExtra.self.enabled,
      auto: configExtra.self.auto,
      apply: configExtra.self.apply,
      running: this.selfRunning,
      ...(this.selfLastAuditAt ? { lastAuditAt: this.selfLastAuditAt } : {}),
      ...(this.selfLastRunAt ? { lastRunAt: this.selfLastRunAt } : {}),
      idleMinutes: configExtra.self.idleMinutes,
      runsToday: this.selfRunsDay,
      maxRunsDay: configExtra.self.maxRunsDay,
      tokensToday: this.selfTokensToday,
      maxTokensDay: configExtra.self.maxTokensDay,
      backlog: this.backlog.list(),
      health: { ...this.selfHealth },
    };
  }

  private emitSelf(): void {
    this.emitEvent({ type: "self", self: this.selfView() });
  }

  async selfAudit(): Promise<SelfView> {
    const result = await auditRepo(config.root);
    this.selfHealth = { ...this.selfHealth, ...result.health };
    this.selfLastAuditAt = Date.now();
    await this.backlog.mergeAudit(result.found);
    this.lastActivityAt = Date.now();
    this.log("info", `self-audit: ${result.found.length} finding(s), ${result.health.files ?? 0} files scanned`);
    this.emitSelf();
    return this.selfView();
  }

  async addBacklogItem(input: {
    title: string;
    detail?: string;
    kind?: string;
    priority?: number;
  }): Promise<{ ok: boolean; item?: BacklogItem; reason?: string }> {
    const title = String(input.title ?? "").trim();
    if (!title) return { ok: false, reason: "title is required" };
    const kinds = ["bug", "test", "docs", "perf", "feature", "security", "chore"];
    const item = await this.backlog.upsert({
      title: title.slice(0, 160),
      detail: String(input.detail ?? "").trim().slice(0, 1200),
      kind: (kinds.includes(String(input.kind)) ? input.kind : "feature") as BacklogItem["kind"],
      priority: Math.max(1, Math.min(5, Number(input.priority) || 3)),
      source: "operator",
    });
    this.lastActivityAt = Date.now();
    this.emitSelf();
    return { ok: true, item };
  }

  async removeBacklogItem(id: string): Promise<{ ok: boolean; reason?: string }> {
    const removed = await this.backlog.remove(id);
    if (!removed) return { ok: false, reason: "no such backlog item" };
    this.emitSelf();
    return { ok: true };
  }

  /**
   * Start one self-improvement run in the background. It works in an isolated
   * git worktree (never the live checkout), verifies with typecheck/build and
   * parks the branch for operator review.
   */
  async runSelfItem(id?: string): Promise<{ ok: boolean; reason?: string; item?: BacklogItem }> {
    if (!configExtra.self.enabled) {
      return { ok: false, reason: "self-improvement is disabled (SELF_ENABLED=0)" };
    }
    if (config.dry) {
      return { ok: false, reason: "self-improvement needs a live model — the board is in dry mode" };
    }
    if (this.selfRunning) return { ok: false, reason: "a self-improvement run is already in progress" };
    if (this.busy) return { ok: false, reason: "bus busy — wait for the current run" };
    if (!this.booted) return { ok: false, reason: "board is still booting" };
    this.rollSelfCounters();
    const items = this.backlog.list();
    if (items.some((item) => item.status === "review")) {
      return { ok: false, reason: "an earlier change is waiting for review — apply or discard it first" };
    }
    const target = id ? items.find((item) => item.id === id) : items.find((item) => item.status === "open");
    if (!target) {
      return {
        ok: false,
        reason: id ? "no such backlog item" : "no open backlog item — run an audit or add one first",
      };
    }
    if (this.selfRunsDay >= configExtra.self.maxRunsDay) {
      return { ok: false, reason: `daily self-run cap reached (${configExtra.self.maxRunsDay})` };
    }
    if (this.selfTokensToday >= configExtra.self.maxTokensDay) {
      return { ok: false, reason: "daily self-run token budget spent" };
    }

    this.selfRunning = true;
    this.selfRunsDay += 1;
    await this.backlog.update(target.id, { status: "running" });
    this.log("info", `self-improvement started: ${short(target.title, 70)}`);
    this.emitSelf();
    void this.executeSelfItem(target).finally(() => {
      this.selfRunning = false;
      this.lastActivityAt = Date.now();
      this.emitSelf();
    });
    return { ok: true, item: { ...target, status: "running" } };
  }

  private async executeSelfItem(target: BacklogItem): Promise<void> {
    const before = this.totalAgentTokens();
    let worktree: Worktree | undefined;
    try {
      const created = await createWorktree(config.root, target.title);
      if ("error" in created) throw new Error(`could not create a worktree: ${created.error}`);
      worktree = created;
      const prompt = [
        "SELF-IMPROVEMENT TASK — you are working on the CadoBoard repository itself, in an isolated git worktree.",
        `BACKLOG ITEM: ${target.title}`,
        target.detail || "No extra detail was recorded.",
        "",
        "Rules:",
        "- This is a disposable worktree of the repo. Never touch .env, secrets, workspace/*.json or node_modules.",
        "- Read the relevant files before editing. Keep the change focused and consistent with the existing code and style.",
        "- Verify with the run tool: `npm run typecheck` and `npm run build` from the worktree root. Fix failures until both pass; if you cannot, report honestly what failed.",
        "- Do not push, do not merge, do not install global packages. The operator will review the diff and decide.",
        "Reply with a short report: what changed, why, which checks passed or failed, and anything left undone.",
      ].join("\n");

      const goal: GoalView = {
        id: uid("goal"),
        text: prompt,
        status: "planning",
        round: 0,
        startedAt: Date.now(),
        think: {
          mode: "think",
          attempts: 0,
          maxAttempts: config.think.maxAttempts,
          score: 0,
          criteria: [],
          steps: [],
        },
      };
      const scoped = new ScopedFolder(worktree.path);
      const previousGoal = this.goal;
      this.goal = goal;
      this.activeFolder = worktree.path;
      this.runCommands = 0;
      this.setBusy(true);
      this.emitGoal(goal);
      let report = "";
      try {
        await this.execute(goal, undefined, scoped).catch((error) => this.fail(goal, error));
        report =
          goal.status === "done"
            ? goal.result ?? ""
            : [
                `UNVERIFIED (critic ${goal.think?.score ?? 0}/100)`,
                goal.think?.stopReason ?? goal.error ?? "",
                goal.result ?? "",
              ]
                .filter(Boolean)
                .join("\n");
      } finally {
        this.setBusy(false);
        this.activeFolder = undefined;
        this.goal = previousGoal;
      }
      const diff = await worktreeDiff(worktree);
      const verified = goal.status === "done";
      await this.backlog.update(target.id, {
        status: verified ? "review" : "open",
        branch: worktree.branch,
        worktree: worktree.path,
        report: report.slice(0, 4000),
        diffStat: (diff.stat || "(no file changes)").slice(0, 4000),
        ...(verified ? {} : { worktree: worktree.path }),
      });
      this.selfHealth.typecheck = verified ? "pass" : "unknown";
      this.log(
        verified ? "info" : "warn",
        `self-improvement "${short(target.title, 60)}" ${verified ? "ready for review" : "not verified"} on ${worktree.branch}`,
      );
    } catch (error) {
      await this.backlog.update(target.id, {
        status: "open",
        ...(worktree ? { branch: worktree.branch, worktree: worktree.path } : {}),
        report: `self-run failed: ${(error as Error).message}`,
      });
      this.log("error", `self-improvement failed: ${(error as Error).message}`);
    } finally {
      this.selfTokensToday += Math.max(0, this.totalAgentTokens() - before);
      this.selfLastRunAt = Date.now();
      this.lastActivityAt = Date.now();
      this.emitSelf();
    }
  }

  /** Operator-approved apply: merge the reviewed branch into the live checkout. */
  async applySelfItem(id: string): Promise<{ ok: boolean; reason?: string; report?: string }> {
    if (this.busy || this.selfRunning) return { ok: false, reason: "a run is in progress — wait for it" };
    const item = this.backlog.list().find((entry) => entry.id === id);
    if (!item?.branch) return { ok: false, reason: "this item has no branch to apply" };
    if (item.status !== "review") return { ok: false, reason: "item is not awaiting review" };
    const dirty = await runCommand(
      { cmd: "git", args: ["status", "--porcelain"] },
      config.root,
      { install: false, network: false, scripts: false },
    );
    if (dirty.blocked || dirty.exitCode !== 0) return { ok: false, reason: "git status failed" };
    if (dirty.stdout.trim()) {
      return {
        ok: false,
        reason: "the live checkout has uncommitted changes — commit or stash them first, then apply",
      };
    }
    const merge = await runCommand(
      {
        cmd: "git",
        args: ["merge", "--no-ff", "-m", `Merge self-improvement: ${item.title}`, item.branch],
      },
      config.root,
      { install: false, network: false, scripts: false },
    );
    await this.permissions.audit({
      action: "self.apply",
      agent: "operator",
      command: `git merge --no-ff ${item.branch}`,
      cwd: config.root,
      exitCode: merge.exitCode,
      ms: merge.ms,
      ok: merge.exitCode === 0,
      ...(merge.exitCode === 0 ? {} : { note: short(merge.stderr || merge.stdout, 220) }),
    });
    if (merge.exitCode !== 0) {
      return { ok: false, reason: `merge failed: ${short(merge.stderr || merge.stdout || "unknown", 240)}` };
    }
    if (item.worktree) {
      await removeWorktree(config.root, { path: item.worktree, branch: item.branch }, false);
    }
    const report = `${item.report ?? ""}\n\nApplied to the live checkout. Restart the app (npm run dev / npm start) to load the change.`.trim();
    await this.backlog.update(id, { status: "done", report: report.slice(0, 4000) });
    this.lastActivityAt = Date.now();
    this.log("info", `applied self-improvement: ${short(item.title, 70)} — restart the app to load it`);
    this.emitSelf();
    return { ok: true, report };
  }

  /** Throw away a reviewed branch/worktree. */
  async discardSelfItem(id: string): Promise<{ ok: boolean; reason?: string }> {
    if (this.busy || this.selfRunning) return { ok: false, reason: "a run is in progress — wait for it" };
    const item = this.backlog.list().find((entry) => entry.id === id);
    if (!item) return { ok: false, reason: "no such backlog item" };
    if (item.branch && item.worktree) {
      await removeWorktree(config.root, { path: item.worktree, branch: item.branch }, true);
    }
    await this.backlog.update(id, { status: "dismissed" });
    this.lastActivityAt = Date.now();
    this.emitSelf();
    this.log("info", `discarded self-improvement branch ${item.branch ?? "(none)"}`);
    return { ok: true };
  }

  private startSelfLoop(): void {
    if (this.selfTimer) return;
    this.selfTimer = setInterval(() => {
      void this.maybeSelfRun().catch(() => undefined);
    }, 60_000);
    this.selfTimer.unref?.();
  }

  private async maybeSelfRun(): Promise<void> {
    if (!configExtra.self.enabled || !configExtra.self.auto) return;
    if (config.dry || this.selfRunning || this.busy || !this.booted) return;
    if (Date.now() - this.lastActivityAt < configExtra.self.idleMinutes * 60_000) return;
    this.rollSelfCounters();
    if (this.selfRunsDay >= configExtra.self.maxRunsDay) return;
    if (this.selfTokensToday >= configExtra.self.maxTokensDay) return;
    const items = this.backlog.list();
    if (items.some((item) => item.status === "review" || item.status === "running")) return;
    const open = items.find((item) => item.status === "open");
    if (!open) {
      if (!this.selfLastAuditAt || Date.now() - this.selfLastAuditAt > 6 * 3_600_000) {
        await this.selfAudit().catch(() => undefined);
      }
      return;
    }
    if (configExtra.self.apply) {
      // Reserved: auto-apply is intentionally not wired to merge without review.
      this.log("info", `self-improvement: SELF_APPLY is on but changes still wait for review`);
    }
    await this.runSelfItem(open.id).catch(() => undefined);
  }

  /* --------------------------- dispatch --------------------------- */

  private async dispatch(item: QueueItem, round: number, folder?: ScopedFolder): Promise<void> {
    const manifest = this.registry.agents.get(item.agent);
    item.done = true;
    if (!manifest) return;

    this.bus.send({
      src: "cpu",
      dst: item.agent,
      kind: "REQUEST",
      label: short(item.title, 30),
    });
    this.setAgent(item.agent, { state: "busy", task: item.brief });

    try {
      let result: { text: string; tokens: number } | undefined;
      let workerName: string | undefined;

      // Non-folder units may run on a real LAN worker PC when one is ready.
      const worker = !folder ? this.workerHub.pickIdle() : undefined;
      if (worker) {
        try {
          const remote: WorkerResult = await this.workerHub.dispatch(worker.id, {
            id: uid("task"),
            brief: item.brief,
            system: manifest.system,
            goalId: this.goal?.id,
            goalText: this.goal?.text,
          });
          if (!remote.ok) throw new Error(remote.error ?? "worker task failed");
          result = { text: remote.text, tokens: remote.tokens };
          workerName = worker.name;
        } catch (workerError) {
          this.log(
            "warn",
            `worker ${worker.name} fallback → local dispatch: ${(workerError as Error).message}`,
            item.agent,
          );
        }
      }

      if (!result) {
        const local = await runTask({
          manifest,
          brief: item.brief,
          context: this.contextSlice(1600),
          invoke: this.invokerFor(item.agent),
          tools: this.toolContext(item.agent, 0, folder),
          goalText: folder ? this.goal?.text : undefined,
        });
        result = { text: local.text, tokens: local.tokens };
      }

      if (workerName) {
        this.log("info", `${item.agent} ran on worker ${workerName}`);
      }

      this.blackboard.set(`result:${item.agent}:r${round}`, result.text, item.agent);

      const view = this.agents.get(item.agent);
      if (view) {
        view.tokens += result.tokens;
        view.requests += 1;
      }

      this.bus.send({
        src: item.agent,
        dst: "cpu",
        kind: "RESPONSE",
        label: `${result.tokens} tok${workerName ? ` · via ${short(workerName, 18)}` : ""}`,
        tokens: result.tokens,
      });
      this.setAgent(item.agent, {
        state: "idle",
        task: undefined,
        last: short(result.text, 180),
      });
      this.log("info", `${item.agent} → ${short(result.text, 110)}`, item.agent);
    } catch (error) {
      const view = this.agents.get(item.agent);
      if (view) {
        view.errors += 1;
        view.requests += 1;
      }
      this.bus.send({
        src: item.agent,
        dst: "chipset",
        kind: "INTERRUPT",
        label: "fault",
      });
      this.setAgent(item.agent, {
        state: "error",
        task: undefined,
        last: (error as Error).message,
      });

      if (error instanceof BudgetError) {
        this.log("warn", `PSU refused ${item.agent}: ${error.message}`, item.agent);
      } else if (error instanceof LlmError) {
        this.log("error", `${item.agent} gateway error: ${error.message}`, item.agent);
      } else {
        this.log("error", `${item.agent} fault: ${(error as Error).message}`, item.agent);
      }
    }
  }

  /* ------------------------- self-extension ------------------------- */

  extend(): { ok: boolean; reason?: string } {
    if (this.busy) return { ok: false, reason: "bus busy — wait for the current run" };
    if (this.board.freeSlots.length === 0) {
      return { ok: false, reason: "no free PCIe slot — roll the board back first" };
    }

    const nic = this.registry.agents.get("nic");
    if (!nic) return { ok: false, reason: "NIC agent missing" };

    this.setBusy(true);
    this.log("info", "extension cycle — NIC asked to fabricate a peripheral");

    void (async () => {
      this.bus.send({ src: "cpu", dst: "nic", kind: "REQUEST", label: "fabricate" });
      this.setAgent("nic", { state: "busy", task: "fabricate a peripheral" });

      try {
        const result = await runTask({
          manifest: nic,
          brief: EXTEND_BRIEF,
          context: this.contextSlice(1200),
          invoke: this.invokerFor("nic"),
          tools: this.toolContext("nic"),
          forceTool: "write_peripheral",
        });

        const view = this.agents.get("nic");
        if (view) {
          view.tokens += result.tokens;
          view.requests += 1;
        }

        this.bus.send({
          src: "nic",
          dst: "chipset",
          kind: "BROADCAST",
          label: "enumerate",
        });
        this.setAgent("nic", {
          state: "idle",
          task: undefined,
          last: short(result.text, 160),
        });
      } catch (error) {
        const view = this.agents.get("nic");
        if (view) view.errors += 1;
        this.setAgent("nic", {
          state: "error",
          task: undefined,
          last: (error as Error).message,
        });
        this.log("error", `fabrication failed: ${(error as Error).message}`, "nic");
      } finally {
        this.setBusy(false);
      }
    })();

    return { ok: true };
  }

  /**
   * Operator → chip (or sub:<worker>). Click a chip, ask it something directly:
   * the request enters through the NIC, the chip lights up, and its tool loop
   * runs with the same budget, blackboard and peer channels as any dispatched
   * unit. Asking sub:<worker> runs one keyless free model directly.
   */
  async ask(
    target: string,
    question: string,
  ): Promise<{ ok: boolean; answer?: string; tokens?: number; reason?: string }> {
    const id = target.trim().toLowerCase();
    const text = question.trim();
    if (!text) return { ok: false, reason: "empty question" };
    if (!this.booted) return { ok: false, reason: "board is still booting" };
    if (this.busy) return { ok: false, reason: "bus busy — wait for the current run" };

    if (id === "sub") {
      return { ok: false, reason: "pick a worker — ask sub:<worker> (e.g. sub:scout)" };
    }

    if (id.startsWith("sub:")) {
      const worker = id.slice(4).trim();
      if (!this.subViews.has(worker)) {
        return { ok: false, reason: `no such subagent: ${worker} — roster: ${[...this.subViews.keys()].join(", ")}` };
      }
      if (!config.free.enabled) return { ok: false, reason: "free pool is disabled (FREE_ENABLED=0)" };

      this.setBusy(true);
      this.log("bus", `operator → sub:${worker}: ${short(text, 110)}`, `sub:${worker}`);
      try {
        const result = await this.runSubagent(worker, text, "operator", "nic");
        return result.ok
          ? { ok: true, answer: result.answer, tokens: result.tokens }
          : { ok: false, reason: result.reason };
      } finally {
        this.setBusy(false);
      }
    }

    const manifest = this.registry.agents.get(id);
    if (!manifest) return { ok: false, reason: `no such chip: ${id}` };

    this.setBusy(true);
    this.log("bus", `operator → ${id}: ${short(text, 110)}`, id);

    try {
      this.bus.send({ src: "nic", dst: id, kind: "REQUEST", label: short(text, 26) });
      this.setAgent(id, { state: "busy", task: text });

      const result = await runTask({
        manifest,
        brief: text,
        context: this.contextSlice(1800),
        invoke: this.invokerFor(id),
        tools: this.toolContext(id),
      });

      this.blackboard.set(`ask:${id}`, result.text, id);

      const view = this.agents.get(id);
      if (view) {
        view.tokens += result.tokens;
        view.requests += 1;
      }

      this.bus.send({
        src: id,
        dst: "nic",
        kind: "RESPONSE",
        label: `${result.tokens} tok`,
        tokens: result.tokens,
      });
      this.setAgent(id, {
        state: "idle",
        task: undefined,
        last: short(result.text, 220),
      });
      this.log("info", `${id} → ${short(result.text, 140)}`, id);

      return { ok: true, answer: result.text, tokens: result.tokens };
    } catch (error) {
      const message = (error as Error).message;
      const view = this.agents.get(id);
      if (view) {
        view.errors += 1;
        view.requests += 1;
      }
      this.bus.send({ src: id, dst: "chipset", kind: "INTERRUPT", label: "fault" });
      this.setAgent(id, { state: "error", task: undefined, last: message });
      if (error instanceof BudgetError) {
        this.log("warn", `PSU refused ${id}: ${message}`, id);
      } else if (error instanceof LlmError) {
        this.log("error", `${id} gateway error: ${message}`, id);
      } else {
        this.log("error", `${id} fault: ${message}`, id);
      }
      return { ok: false, reason: message };
    } finally {
      this.setBusy(false);
    }
  }

  /**
   * The TEST BENCH behind the `run` tool: permission checks (asking the
   * operator when the grant is missing), argv-only execution, audit trail and
   * command evidence pinned for the critic and the reply.
   */
  private async benchRun(
    agentId: string,
    folder: ScopedFolder,
    input: { cmd: string; args?: string[]; timeoutMs?: number; net?: boolean; cwd?: string },
  ): Promise<string> {
    if (this.runCommands >= configExtra.bench.maxCommands) {
      return `rejected: this run already used its ${configExtra.bench.maxCommands} commands — report what you have`;
    }
    const args = input.args ?? [];
    const base =
      input.cmd
        .replace(/\\/g, "/")
        .split("/")
        .pop()
        ?.toLowerCase()
        .replace(/\.exe$/, "") ?? "";
    const sub = (args[0] ?? "").toLowerCase();
    const wantsInstall = base === "npm" && ["install", "i", "ci", "add"].includes(sub);
    const wantsNet = input.net === true || wantsInstall;
    let grants = this.permissions.grantFor(folder.root);
    const ask = async (kind: "install" | "network", need: string) => {
      const outcome = await this.permissions.request({
        kind,
        need,
        reason: `A chip wants to run: ${input.cmd} ${args.join(" ")}`.trim().slice(0, 300),
        detail: `${input.cmd} ${args.join(" ")}`.trim().slice(0, 300),
        folder: folder.root,
        ...(this.activeConversationId ? { conversationId: this.activeConversationId } : {}),
      });
      return outcome.decision;
    };

    if (wantsInstall && !grants.install) {
      const decision = await ask("install", "package installation (npm install) in this project");
      if (decision !== "approved") {
        return `the operator ${decision} package installation — report that dependencies could not be installed`;
      }
      grants = { ...grants, install: true };
    }
    if (wantsNet && !grants.network) {
      const decision = await ask(
        "network",
        `network access for ${input.cmd} ${args.join(" ")}`.trim().slice(0, 120),
      );
      if (decision !== "approved") {
        return `the operator ${decision} network access — report that the command could not run online`;
      }
      grants = { ...grants, network: true };
    }

    this.runCommands += 1;
    const result = await runCommand(
      {
        cmd: input.cmd,
        args,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(Number.isFinite(input.timeoutMs) && (input.timeoutMs as number) > 0
          ? { timeoutMs: input.timeoutMs }
          : {}),
        ...(input.net ? { net: true } : {}),
        agent: agentId,
      },
      folder.root,
      grants,
    );

    await this.permissions.audit({
      action: result.blocked ? "bench.blocked" : "bench.run",
      agent: agentId,
      command: result.command,
      cwd: result.cwd,
      exitCode: result.exitCode,
      ms: result.ms,
      ok: result.ok,
      ...(result.blocked ? { note: result.blocked } : {}),
    });

    if (result.blocked) {
      this.log("warn", `${agentId} run refused: ${short(result.blocked, 120)}`, agentId);
      return `rejected: ${result.blocked}`;
    }

    const think = this.goal?.think;
    if (think) {
      const runs = (think.runs ??= []);
      runs.push(result.evidence);
      if (runs.length > 20) runs.splice(0, runs.length - 20);
      this.emitGoal(this.goal!);
    }
    this.blackboard.set(
      `run:${this.runCommands}`,
      `${result.command} → exit ${result.exitCode ?? "none"}\n${result.stdout.slice(0, 1200)}${
        result.stderr ? `\n[stderr] ${result.stderr.slice(0, 800)}` : ""
      }`,
      agentId,
    );
    this.log(
      result.ok ? "info" : "warn",
      `${agentId} ran ${short(result.command, 86)} → exit ${result.exitCode ?? "none"}`,
      agentId,
    );
    const body = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n[stderr]\n");
    return `exit ${result.exitCode ?? "none"}${result.timedOut ? " (timed out)" : ""} in ${result.ms}ms\n${short(
      body || "(no output)",
      4000,
    )}`;
  }

  /** Append a trace step for a pause that needs the operator (need/blocked). */
  private pushNeedStep(phase: "need" | "blocked", title: string, detail?: string): void {
    const think = this.goal?.think;
    if (!think) return;
    think.steps.push({
      n: think.steps.length + 1,
      phase,
      title,
      ...(detail ? { detail: short(detail, 420) } : {}),
      at: Date.now(),
    });
    if (think.steps.length > 80) think.steps.splice(0, think.steps.length - 80);
    this.emitGoal(this.goal!);
  }

  private toolContext(agentId: string, depth = 0, folder?: ScopedFolder): ToolContext {
    return {
      agentId,
      blackboard: this.blackboard,
      log: (level, text) => this.log(level, text, agentId),
      ...(folder ? { folder } : {}),

      ...(folder
        ? {
            run: async (input) => this.benchRun(agentId, folder, input),
          }
        : {}),

      requestCapability: async (input) => {
        this.pushNeedStep("need", `Waiting for operator: ${short(input.need, 140)}`, input.reason);
        const result = await this.permissions.request({
          kind: input.kind,
          need: input.need,
          reason: input.reason,
          ...(input.detail ? { detail: input.detail } : {}),
          ...(this.activeFolder ? { folder: this.activeFolder } : {}),
          ...(this.activeConversationId ? { conversationId: this.activeConversationId } : {}),
        });
        const think = this.goal?.think;
        if (result.decision === "approved") {
          this.log("info", `${agentId} asked for ${input.need} — operator approved`, agentId);
          return result.answer
            ? `approved — operator answered: ${result.answer}`
            : "approved — continue";
        }
        if (result.decision === "denied") {
          this.log("warn", `${agentId} asked for ${input.need} — operator denied`, agentId);
          return "denied by the operator — stop and report what you could not do without it";
        }
        if (think) {
          think.stopReason = `a capability request went unanswered: ${input.need}`;
          this.pushNeedStep("blocked", `No answer for: ${short(input.need, 120)}`, think.stopReason);
          this.emitGoal(this.goal!);
        }
        return "no answer arrived before the request expired — report the blocker instead of retrying";
      },

      askUser: async (input) => {
        this.pushNeedStep("need", `Asking operator: ${short(input.question, 140)}`, input.question);
        const result = await this.permissions.request({
          kind: "input",
          need: short(input.question, 120),
          reason: input.question,
          ...(input.options?.length ? { detail: `Suggestions: ${input.options.join(" / ")}` } : {}),
          ...(this.activeFolder ? { folder: this.activeFolder } : {}),
          ...(this.activeConversationId ? { conversationId: this.activeConversationId } : {}),
        });
        if (result.decision === "approved") {
          return result.answer
            ? `operator answered: ${result.answer}`
            : "operator approved — continue with your best judgement and say what you chose";
        }
        if (result.decision === "denied") {
          return "operator declined to answer — proceed with the safest default and say so";
        }
        return "no answer arrived before the request expired — report what you could not determine";
      },

      askAgent: async (target, question) => {
        if (depth > 0) return "rejected: peer questions cannot be nested";
        if (target === agentId) return "rejected: a chip cannot ask itself";

        const manifest = this.registry.agents.get(target);
        if (!manifest) {
          const roster = [...this.registry.agents.keys()].join(", ");
          return `rejected: unknown chip "${target}". Roster: ${roster}`;
        }

        this.bus.send({
          src: agentId,
          dst: target,
          kind: "REQUEST",
          label: short(question, 30),
        });
        this.setAgent(target, { state: "busy", task: question });

        try {
          const result = await runTask({
            manifest,
            brief: question,
            context: this.contextSlice(1200),
            invoke: this.invokerFor(target),
            tools: this.toolContext(target, depth + 1, folder),
            depth: depth + 1,
            goalText: folder ? this.goal?.text : undefined,
          });

          const view = this.agents.get(target);
          if (view) {
            view.tokens += result.tokens;
            view.requests += 1;
          }

          this.bus.send({
            src: target,
            dst: agentId,
            kind: "RESPONSE",
            label: `${result.tokens} tok`,
            tokens: result.tokens,
          });
          this.setAgent(target, {
            state: "idle",
            task: undefined,
            last: short(result.text, 180),
          });
          this.log(
            "bus",
            `${agentId} asked ${target}: ${short(question, 70)} → ${short(result.text, 100)}`,
            agentId,
          );
          return short(result.text, 600);
        } catch (error) {
          const view = this.agents.get(target);
          if (view) view.errors += 1;
          this.setAgent(target, {
            state: "error",
            task: undefined,
            last: (error as Error).message,
          });
          this.log(
            "warn",
            `${agentId} → ${target} unanswered: ${(error as Error).message}`,
            target,
          );
          return `no answer: ${(error as Error).message}`;
        }
      },

      delegate: async (worker, task) => {
        if (depth > 0) return "rejected: a peer answering at depth cannot delegate";
        const id = worker.trim().toLowerCase();
        if (!this.subViews.has(id)) {
          return `rejected: unknown subagent "${worker}". Roster: ${[...this.subViews.keys()].join(", ")}`;
        }
        const result = await this.runSubagent(id, task, agentId, agentId);
        return result.ok ? result.answer : `subagent error: ${result.reason}`;
      },

      writePeripheral: async (input) => {
        const slot = this.board.freeSlots[0];
        if (!slot) throw new Error("no free PCIe slot");

        const snapshot = await this.workspace.snapshot(`before ${input.name}`);
        this.board.snapshots = [snapshot, ...this.board.snapshots].slice(0, 30);

        const file = await this.workspace.writePeripheral({ ...input, slot, by: agentId });
        await this.reloadAgents();

        this.bus.send({ src: "chipset", dst: "pcie", kind: "BROADCAST", label: "hot-plug" });
        this.log("info", `${file.name} hot-plugged into ${slot}`, agentId);
        return slot;
      },
    };
  }

  /* ---------------------------- actions ---------------------------- */

  async revert(snapshotId: string): Promise<{ ok: boolean; reason?: string }> {
    if (this.busy) return { ok: false, reason: "bus busy" };
    try {
      await this.workspace.revert(snapshotId);
      await this.reloadAgents();
      this.log("warn", `board rolled back to snapshot ${snapshotId}`);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
  }

  reset(): void {
    this.blackboard.clear();
    this.goal = null;
    this.emitEvent({ type: "goal", goal: null });
    this.emitEvent({ type: "pcs", pcs: this.pcsView() });
    for (const id of this.registry.agents.keys()) {
      this.setAgent(id, { state: "idle", task: undefined, last: undefined });
    }
    for (const [id, view] of this.subViews) {
      view.state = "idle";
      view.task = undefined;
      this.emitEvent({ type: "subagent", subagent: { ...view }, pool: this.freePool.view() });
    }
    this.syncSubHub();
    this.log("warn", "board reset — blackboard cleared");
  }

  /* ---------------------------- helpers ---------------------------- */

  private setAgent(id: string, patch: Partial<AgentView>): void {
    const view = this.agents.get(id);
    if (!view) return;
    Object.assign(view, patch);
    this.emitEvent({ type: "agent", agent: { ...view } });
  }

  private log(level: LogLevel, text: string, agent?: string): void {
    this.logSeq += 1;
    const entry: LogEntry = { id: this.logSeq, at: Date.now(), level, text, agent };
    this.logs.push(entry);
    if (this.logs.length > 400) this.logs.shift();
    this.emitEvent({ type: "log", entry });
  }
}
