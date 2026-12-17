import type {
  AgentView,
  BoardView,
  BootLine,
  GoalView,
  LogEntry,
  LogLevel,
  ServerEvent,
  Snapshot,
} from "../../shared/types.ts";
import { Blackboard } from "./blackboard.ts";
import { Bus } from "./bus.ts";
import { config } from "./config.ts";
import { BudgetError, Governor } from "./governor.ts";
import { chat, LlmError } from "./llm.ts";
import { Registry } from "./registry.ts";
import { runTask } from "./runtime.ts";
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

const POST_CODES: [string, string][] = [
  ["0x01", "CPU microcode signature verified"],
  ["0x02", "DRAM training — 4 slots, 128K context window"],
  ["0x03", "PCIe enumeration — lanes open for hot-plug"],
  ["0x04", "Power rails nominal — governor armed"],
  ["0x05", "Agent manifests loaded from disk"],
  ["0x06", "Bus arbitration online"],
  ["0x7F", "POST complete — handing control to CPU0"],
];

const EXTEND_BRIEF = [
  "The operator asked the board to grow.",
  "Fabricate exactly one new peripheral agent for a free PCIe slot.",
  "Pick a capability the board genuinely lacks right now, give it a short chip name,",
  "and describe its role in one sentence. Use the write_peripheral tool.",
].join(" ");

/**
 * The board. Owns the clock, the bus, the blackboard, the power governor and
 * the run loop that turns an operator goal into bus traffic.
 */
export class Simulation {
  private readonly bus: Bus;
  private readonly governor: Governor;
  private readonly blackboard: Blackboard;
  private readonly registry: Registry;
  private readonly workspace: Workspace;

  private readonly agents = new Map<string, AgentView>();
  private readonly logs: LogEntry[] = [];
  private readonly boot: BootLine[] = [];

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
    freeSlots: ["PCIE-1", "PCIE-2"],
  };

  constructor(private readonly emit: (event: ServerEvent) => void) {
    this.blackboard = new Blackboard(() => {
      this.emit({ type: "cache", cache: this.blackboard.list() });
    });
    this.bus = new Bus(emit);
    this.governor = new Governor((psu) => this.emit({ type: "psu", psu }));
    this.registry = new Registry({
      agents: config.dirs.agents,
      peripherals: `${config.dirs.workspace}/peripherals`,
    });
    this.workspace = new Workspace(config.dirs.workspace);
  }

  async init(): Promise<void> {
    await this.workspace.init();
    await this.reloadAgents(true);
    this.startClock();
    void this.bootSequence();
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
      agents: [...this.agents.values()].map((agent) => ({ ...agent })),
      psu: this.governor.view(),
      board: this.board,
      goal: this.goal ? { ...this.goal } : null,
      cache: this.blackboard.list(),
      logs: this.logs.slice(-140),
      boot: this.boot,
    };
  }

  private setBusy(value: boolean): void {
    if (this.busy === value) return;
    this.busy = value;
    this.emit({ type: "busy", busy: value });
  }

  /* ----------------------------- clock ----------------------------- */

  private startClock(): void {
    this.timer = setInterval(() => {
      this.tick += 1;
      this.emit({ type: "tick", tick: this.tick, running: this.running });

      if (this.tick % 5 === 0) {
        this.bus.send({ src: "clock", dst: "chipset", kind: "DMA", label: "TSC refresh" });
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

  private async bootSequence(): Promise<void> {
    this.log("info", "power good — POST starting");
    await sleep(300);

    for (const [code, text] of POST_CODES) {
      await sleep(230);
      const line: BootLine = { code, text };
      this.boot.push(line);
      this.emit({ type: "boot", line });
      this.log("info", `${code}  ${text}`);
    }

    this.booted = true;
    this.running = true;
    this.log(
      "info",
      config.dry
        ? "dry mode — no API key, responses are local stand-ins"
        : `gateway ${config.baseUrl} · model ${config.model}`,
    );
  }

  /* ----------------------------- roster ----------------------------- */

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
      if (!this.registry.agents.has(id)) this.agents.delete(id);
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

    this.emit({ type: "board", board: this.board });
    for (const agent of this.agents.values()) this.emit({ type: "agent", agent: { ...agent } });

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
    };

    this.goal = goal;
    this.emit({ type: "goal", goal: { ...goal } });
    this.setBusy(true);

    void this.execute(goal)
      .catch((error) => this.fail(goal, error))
      .finally(() => {
        this.setBusy(false);
      });

    return { ok: true };
  }

  private async execute(goal: GoalView): Promise<void> {
    this.log("info", `operator goal: ${short(goal.text, 130)}`);
    this.blackboard.set("goal", goal.text, "operator");

    await this.bus.deliver({
      src: "nic",
      dst: "cpu",
      kind: "REQUEST",
      label: short(goal.text, 34),
    });

    const queue = await this.decompose(goal);
    if (queue.length === 0) {
      this.fail(goal, new Error("BIOS produced no dispatchable tasks"));
      return;
    }

    this.log(
      "bus",
      `task graph: ${queue.map((item) => `${item.agent}:${item.title}`).join(" | ")}`,
      "bios",
    );

    let notes: string[] = [];

    for (let round = 1; round <= config.maxRounds; round += 1) {
      goal.round = round;
      goal.status = "running";
      this.emit({ type: "goal", goal: { ...goal } });
      this.log("info", `cycle ${round}/${config.maxRounds}`);

      const next = await this.plan(round, queue);
      if (next.length === 0 && notes.length === 0) break;

      await Promise.all(next.map((item) => this.dispatch(item, round)));
      notes = this.blackboard.notes();

      const verdict = await this.synthesise(round, notes);
      if (verdict.done) {
        goal.status = "done";
        goal.result = verdict.result;
        this.emit({ type: "goal", goal: { ...goal } });
        this.bus.send({ src: "cpu", dst: "nic", kind: "RESPONSE", label: "result out" });
        this.log("info", `goal complete: ${short(verdict.result, 150)}`);
        return;
      }
    }

    goal.status = "done";
    goal.result =
      this.blackboard.notes().slice(-1)[0] ??
      "Cycle budget exhausted before the board reached consensus.";
    this.emit({ type: "goal", goal: { ...goal } });
    this.log("warn", "cycle budget exhausted — reporting partial result");
  }

  private fail(goal: GoalView, error: unknown): void {
    goal.status = "error";
    goal.error = (error as Error).message;
    this.emit({ type: "goal", goal: { ...goal } });

    if (error instanceof BudgetError) {
      this.log("warn", `PSU refused work: ${error.message}`);
    } else if (error instanceof LlmError) {
      this.log("error", `gateway: ${error.message}`);
    } else {
      this.log("error", `run failed: ${(error as Error).message}`);
    }
  }

  /* --------------------------- reasoning --------------------------- */

  private async decompose(goal: GoalView): Promise<QueueItem[]> {
    const bios = this.registry.agents.get("bios");
    if (!bios) throw new Error("BIOS agent missing");

    this.setAgent("bios", { state: "busy", task: "decompose goal" });
    this.setAgent("cpu", { state: "busy", task: "awaiting task graph" });
    await this.bus.deliver({ src: "bios", dst: "cpu", kind: "REQUEST", label: "handoff" });

    const roster = [...this.registry.agents.values()]
      .map((agent) => `${agent.id} — ${agent.name}: ${agent.role}`)
      .join("\n");

    const res = await this.call({
      purpose: "bios",
      system: bios.system,
      user: `OPERATOR GOAL\n${goal.text}\n\nBOARD ROSTER\n${roster}\n\nReturn the task graph as JSON.`,
      meta: { goal: goal.text },
      maxTokens: 700,
    });

    this.setAgent("bios", { state: "idle", task: undefined });
    this.setAgent("cpu", { state: "idle", task: undefined });

    const parsed = parseJson<{ summary?: string; tasks?: any[] }>(res.text);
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

    if (parsed?.summary) this.blackboard.set("bios:summary", String(parsed.summary), "bios");

    return queue;
  }

  private async plan(round: number, queue: QueueItem[]): Promise<QueueItem[]> {
    const remaining = queue.filter((item) => !item.done);
    if (remaining.length === 0) return [];

    const cpu = this.registry.agents.get("cpu");
    if (!cpu) return remaining.slice(0, 2);

    this.setAgent("cpu", { state: "busy", task: `cycle ${round} planning` });

    const res = await this.call({
      purpose: "plan",
      system: cpu.system,
      user: [
        `CYCLE ${round} of ${config.maxRounds}`,
        "",
        "QUEUE",
        remaining.map((item) => `- ${item.id} → ${item.agent}: ${item.title}`).join("\n"),
        "",
        "BLACKBOARD",
        this.blackboard.digest(2000),
        "",
        "Return JSON with the units to dispatch this cycle.",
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
      if (typeof pick?.brief === "string" && pick.brief.trim()) item.brief = pick.brief.trim();
      chosen.push(item);
    }

    if (chosen.length === 0) chosen.push(...remaining.slice(0, 2));
    return chosen.slice(0, 2);
  }

  private async synthesise(
    round: number,
    notes: string[],
  ): Promise<{ done: boolean; result: string }> {
    const cpu = this.registry.agents.get("cpu");
    if (!cpu) return { done: round >= 2, result: notes.slice(-1)[0] ?? "" };

    this.setAgent("cpu", { state: "busy", task: `cycle ${round} synthesis` });

    const res = await this.call({
      purpose: "synth",
      system: cpu.system,
      user: [
        `CYCLE ${round} of ${config.maxRounds}`,
        "",
        "OPERATOR GOAL",
        this.goal?.text ?? "(unknown)",
        "",
        "BLACKBOARD",
        this.blackboard.digest(2400),
        "",
        "Decide whether the goal is satisfied. Return JSON.",
      ].join("\n"),
      meta: { round, notes },
      maxTokens: 600,
    });

    this.setAgent("cpu", { state: "idle", task: undefined });

    const parsed = parseJson<{ done?: boolean; result?: string }>(res.text);
    if (parsed && typeof parsed.done === "boolean") {
      return { done: parsed.done, result: String(parsed.result ?? notes.slice(-1)[0] ?? "") };
    }
    return { done: round >= 2, result: notes.slice(-1)[0] ?? "No structured verdict returned." };
  }

  /** Live board telemetry prepended to a chip's blackboard slice. */
  private contextSlice(limit: number): string {
    const rail = this.governor.view();
    return [
      `TELEMETRY (live): psu rail ${rail.status} · ${rail.rpm}/${rail.limitRpm} rpm · ${rail.active}/${rail.limitActive} active · ${rail.requestsToday}/${rail.requestBudget} requests today · ${rail.tokensToday}/${rail.tokenBudget} tokens today · tick ${this.tick}`,
      "BLACKBOARD:",
      this.blackboard.digest(limit),
    ].join("\n");
  }

  private async call(opts: {
    purpose: "bios" | "plan" | "synth";
    system: string;
    user: string;
    meta: Record<string, any>;
    maxTokens: number;
  }) {
    await this.governor.acquire();
    let res;
    try {
      res = await chat({
        purpose: opts.purpose,
        json: true,
        maxTokens: opts.maxTokens,
        temperature: 0.4,
        messages: [
          { role: "system", content: opts.system },
          { role: "user", content: opts.user },
        ],
        meta: opts.meta,
      });
    } finally {
      this.governor.release(res?.tokens ?? 0);
    }
    return res!;
  }

  /* --------------------------- dispatch --------------------------- */

  private async dispatch(item: QueueItem, round: number): Promise<void> {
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
      const result = await runTask({
        manifest,
        brief: item.brief,
        context: this.contextSlice(1600),
        governor: this.governor,
        tools: this.toolContext(item.agent),
      });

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
        label: `${result.tokens} tok`,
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
      return { ok: false, reason: "no free PCIe slots — roll the board back first" };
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
          governor: this.governor,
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
   * Operator → chip. Click a chip, ask it something directly: the request
   * enters through the NIC, the chip lights up, and its tool loop runs with
   * the same budget, blackboard and peer channels as any dispatched unit.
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
        governor: this.governor,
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

  private toolContext(agentId: string, depth = 0): ToolContext {
    return {
      agentId,
      blackboard: this.blackboard,
      log: (level, text) => this.log(level, text, agentId),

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
            governor: this.governor,
            tools: this.toolContext(target, depth + 1),
            depth: depth + 1,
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
    this.emit({ type: "goal", goal: null });
    for (const id of this.agents.keys()) {
      this.setAgent(id, { state: "idle", task: undefined, last: undefined });
    }
    this.log("warn", "board reset — blackboard cleared");
  }

  /* ---------------------------- helpers ---------------------------- */

  private setAgent(id: string, patch: Partial<AgentView>): void {
    const view = this.agents.get(id);
    if (!view) return;
    Object.assign(view, patch);
    this.emit({ type: "agent", agent: { ...view } });
  }

  private log(level: LogLevel, text: string, agent?: string): void {
    this.logSeq += 1;
    const entry: LogEntry = { id: this.logSeq, at: Date.now(), level, text, agent };
    this.logs.push(entry);
    if (this.logs.length > 400) this.logs.shift();
    this.emit({ type: "log", entry });
  }
}
