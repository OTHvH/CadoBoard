import { randomUUID } from "node:crypto";
import type {
  ComponentRole,
  PcComponentView,
  PcProvider,
  PcView,
} from "../../shared/types.ts";
import { config } from "./config.ts";

/** A unit of work queued for a real LAN worker PC. Contains no secrets. */
export interface WorkerTaskPayload {
  id: string;
  brief: string;
  system: string;
  goalId?: string;
  goalText?: string;
}

export interface WorkerResult {
  taskId: string;
  ok: boolean;
  text: string;
  tokens: number;
  ms: number;
  error?: string;
  model?: string;
}

export interface WorkerRegistration {
  name: string;
  host?: string;
  platform?: string;
  components?: unknown;
}

const ROLES: ComponentRole[] = ["cpu", "ram", "nic", "gpu", "psu", "hub"];
const PROVIDERS: PcProvider[] = ["kado", "openai", "free", "none"];
const MAX_COMPONENTS = 12;

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "";
}

/**
 * Whitelist what a worker may report about itself. Any extra field (including
 * anything that looks like a key) is dropped before storage or broadcast: the
 * main PC only ever learns whether access exists, never a credential.
 */
function sanitizeComponents(raw: unknown): PcComponentView[] {
  if (!Array.isArray(raw)) return [];
  const out: PcComponentView[] = [];
  for (const entry of raw.slice(0, MAX_COMPONENTS)) {
    if (!entry || typeof entry !== "object") continue;
    const input = entry as Record<string, unknown>;
    const role = ROLES.includes(input.role as ComponentRole) ? (input.role as ComponentRole) : null;
    if (!role) continue;
    const provider = PROVIDERS.includes(input.provider as PcProvider)
      ? (input.provider as PcProvider)
      : "none";
    const name = clip(input.name, 40) || role.toUpperCase();
    const model = clip(input.model, 120) || "(none)";
    const access = input.access === true;
    const accessLabel = clip(input.accessLabel, 60) || (access ? "access present" : "missing access");
    out.push({
      id: clip(input.id, 40) || `${role}-${out.length}`,
      role,
      name,
      model,
      provider,
      access,
      accessLabel,
      state: access ? "ready" : "missing",
      ...(clip(input.note, 160) ? { note: clip(input.note, 160) } : {}),
    });
  }
  return out;
}

/** Component manifest a worker PC reports, built from its own local config. */
export function workerComponents(env: NodeJS.ProcessEnv = process.env): PcComponentView[] {
  const freeOn = config.free.enabled;
  const kadoOn = !config.dry;
  const configured = freeOn || kadoOn;
  const provider: PcProvider = freeOn ? "free" : kadoOn ? "kado" : "none";
  const accessLabel = freeOn
    ? "keyless free pool"
    : kadoOn
      ? "Kado key on worker"
      : "no model access";
  const listed = (env.WORKER_MODELS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const pool = config.free.models;
  const pick = (index: number, fallback: string): string => {
    const fromEnv = listed[index];
    if (fromEnv) return fromEnv;
    if (provider === "free" && pool.length > 0) return pool[index % pool.length];
    return fallback;
  };
  const note = provider === "free" ? "free models may log prompts" : undefined;
  const component = (
    id: string,
    role: ComponentRole,
    name: string,
    model: string,
  ): PcComponentView => ({
    id,
    role,
    name,
    model,
    provider,
    access: configured,
    accessLabel,
    state: configured ? "ready" : "missing",
    ...(note ? { note } : {}),
  });
  return [
    component("cpu", "cpu", "CPU", pick(0, "kado")),
    component("ram", "ram", "RAM", pick(1, "kado")),
    component("nic", "nic", "NIC", pick(2, "kado")),
    component("gpu", "gpu", "GPU", pick(3, "kado")),
    {
      id: "psu",
      role: "psu",
      name: "PSU",
      model: "local power rail",
      provider: "none",
      access: true,
      accessLabel: "local",
      state: "ready",
    },
  ];
}

interface Waiter {
  resolve: (task: WorkerTaskPayload | null) => void;
  timer: NodeJS.Timeout;
}

interface InFlight {
  resolve: (result: WorkerResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface WorkerRecord {
  id: string;
  name: string;
  host: string;
  platform?: string;
  lastSeen: number;
  components: PcComponentView[];
  tasks: number;
  tokens: number;
  errors: number;
  lastModel?: string;
  currentTask?: string;
  queue: WorkerTaskPayload[];
  waiter?: Waiter;
  inflight: Map<string, InFlight>;
}

/**
 * Registry and task bridge for real worker PCs on the LAN. The main PC keeps a
 * bounded queue per worker; workers long-poll `/api/workers/claim`, run the
 * unit with their own free/keyed model, and post the result back. Nothing here
 * stores or transmits credentials — only component metadata and task text.
 */
export class WorkerHub {
  private readonly workers = new Map<string, WorkerRecord>();

  constructor(
    private readonly onChange: (pcs: PcView[]) => void,
  ) {}

  private online(worker: WorkerRecord, now = Date.now()): boolean {
    return now - worker.lastSeen <= config.think.workerOfflineMs;
  }

  private emit(): void {
    this.onChange(this.view());
  }

  register(input: WorkerRegistration): { ok: boolean; id?: string; heartbeatMs?: number; reason?: string } {
    const name = clip(input.name, 60);
    if (!name) return { ok: false, reason: "worker name is required" };
    const components = sanitizeComponents(input.components);
    if (components.length === 0) {
      return { ok: false, reason: "worker must report its components (cpu, ram, nic, gpu at minimum)" };
    }
    const host = clip(input.host, 80) || "lan";
    const platform = clip(input.platform, 80) || undefined;

    let worker = [...this.workers.values()].find(
      (entry) => entry.name === name && entry.host === host,
    );
    if (!worker) {
      worker = {
        id: `pc_${randomUUID().slice(0, 8)}`,
        name,
        host,
        platform,
        lastSeen: Date.now(),
        components,
        tasks: 0,
        tokens: 0,
        errors: 0,
        queue: [],
        inflight: new Map(),
      };
      this.workers.set(worker.id, worker);
    } else {
      worker.components = components;
      worker.platform = platform;
      worker.lastSeen = Date.now();
    }
    this.emit();
    return { ok: true, id: worker.id, heartbeatMs: Math.max(2000, Math.round(config.think.workerOfflineMs / 3)) };
  }

  heartbeat(id: string): boolean {
    const worker = this.workers.get(id);
    if (!worker) return false;
    const wasOffline = !this.online(worker);
    worker.lastSeen = Date.now();
    if (wasOffline) this.emit();
    return true;
  }

  /**
   * Worker long-poll: the next queued unit, null when the poll timed out, or
   * undefined when the worker id is unknown (it must re-register).
   */
  claim(id: string): Promise<WorkerTaskPayload | null | undefined> {
    const worker = this.workers.get(id);
    if (!worker) return Promise.resolve(undefined);
    worker.lastSeen = Date.now();
    const next = worker.queue.shift();
    if (next) {
      worker.currentTask = next.brief.slice(0, 120);
      this.emit();
      return Promise.resolve(next);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (worker.waiter?.timer === timer) worker.waiter = undefined;
        resolve(null);
      }, config.think.workerClaimMs);
      worker.waiter = {
        resolve: (task) => {
          clearTimeout(timer);
          resolve(task);
        },
        timer,
      };
    });
  }

  resolve(id: string, result: WorkerResult): boolean {
    const worker = this.workers.get(id);
    if (!worker) return false;
    worker.lastSeen = Date.now();
    const pending = worker.inflight.get(result.taskId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    worker.inflight.delete(result.taskId);
    worker.tasks += 1;
    if (result.ok) {
      worker.tokens += Math.max(0, Math.round(Number(result.tokens) || 0));
      if (result.model) worker.lastModel = clip(result.model, 120);
    } else {
      worker.errors += 1;
    }
    if (worker.inflight.size === 0) worker.currentTask = undefined;
    this.emit();
    pending.resolve({ ...result, text: clip(result.text, 20_000) });
    return true;
  }

  /** Pick a ready, powered, idle worker (most recently seen first). */
  pickIdle(): PcView | undefined {
    const now = Date.now();
    const candidate = [...this.workers.values()]
      .filter(
        (worker) =>
          this.online(worker, now) &&
          worker.queue.length === 0 &&
          worker.inflight.size === 0 &&
          worker.components.length > 0 &&
          worker.components.every((component) => component.access),
      )
      .sort((a, b) => b.lastSeen - a.lastSeen)[0];
    return candidate ? this.viewOf(candidate, now) : undefined;
  }

  /** Queue one unit on a worker PC and wait for its result (or timeout). */
  dispatch(workerId: string, task: WorkerTaskPayload): Promise<WorkerResult> {
    const worker = this.workers.get(workerId);
    if (!worker) return Promise.reject(new Error(`worker ${workerId} is not registered`));
    if (!this.online(worker)) return Promise.reject(new Error(`worker ${worker.name} is offline`));

    return new Promise<WorkerResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.inflight.delete(task.id);
        worker.queue = worker.queue.filter((entry) => entry.id !== task.id);
        if (worker.inflight.size === 0) worker.currentTask = undefined;
        this.emit();
        reject(new Error(`worker ${worker.name} did not return within ${Math.round(config.think.workerTaskMs / 1000)}s`));
      }, config.think.workerTaskMs);

      worker.inflight.set(task.id, { resolve, reject, timer });
      if (worker.waiter) {
        const waiter = worker.waiter;
        worker.waiter = undefined;
        worker.currentTask = task.brief.slice(0, 120);
        waiter.resolve(task);
        this.emit();
      } else {
        worker.queue.push(task);
        this.emit();
      }
    });
  }

  /** Drop stale workers well past the offline window (keeps the rack tidy). */
  prune(): boolean {
    const cutoff = Date.now() - Math.max(config.think.workerOfflineMs * 20, 10 * 60_000);
    let removed = false;
    for (const [id, worker] of this.workers) {
      if (worker.lastSeen < cutoff && worker.inflight.size === 0 && worker.queue.length === 0) {
        if (worker.waiter) {
          clearTimeout(worker.waiter.timer);
          worker.waiter.resolve(null);
        }
        this.workers.delete(id);
        removed = true;
      }
    }
    if (removed) this.emit();
    return removed;
  }

  /** Sweep offline transitions so the rack UI updates without a request. */
  tick(): void {
    this.prune();
    for (const worker of this.workers.values()) {
      if (worker.currentTask && !this.online(worker)) {
        worker.currentTask = undefined;
      }
    }
  }

  view(): PcView[] {
    const now = Date.now();
    return [...this.workers.values()]
      .map((worker) => this.viewOf(worker, now))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  private viewOf(worker: WorkerRecord, now: number): PcView {
    const online = this.online(worker, now);
    const powered = worker.components.length > 0 && worker.components.every((component) => component.access);
    const state: PcView["state"] = !online
      ? "offline"
      : !powered
        ? "incomplete"
        : worker.currentTask || worker.inflight.size > 0
          ? "busy"
          : "online";
    return {
      id: worker.id,
      name: worker.name,
      role: "worker",
      host: worker.host,
      ...(worker.platform ? { platform: worker.platform } : {}),
      state,
      online,
      powered,
      lastSeen: worker.lastSeen,
      components: worker.components.map((component) => ({ ...component })),
      tasks: worker.tasks,
      tokens: worker.tokens,
      errors: worker.errors,
      ...(worker.currentTask ? { currentTask: worker.currentTask } : {}),
    };
  }
}
