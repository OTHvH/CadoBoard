import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const srcDir = dirname(fileURLToPath(import.meta.url));

/** Repository root, regardless of which folder npm ran the script from. */
export const ROOT = resolve(srcDir, "../..");

loadEnv({ path: resolve(ROOT, ".env") });

const apiKey = (process.env.KADO_API_KEY ?? "").trim();
const openaiKey = (process.env.OPENAI_API_KEY ?? "").trim();
const openaiModel = (process.env.OPENAI_MODEL ?? "").trim();

/**
 * Shared secret for real LAN worker PCs. Read from WORKER_TOKEN or generated
 * once in workspace/worker-token (gitignored). It is only ever checked on the
 * server and printed to the local console — never sent to the browser.
 */
function workerToken(): string {
  const fromEnv = (process.env.WORKER_TOKEN ?? "").trim();
  if (fromEnv) return fromEnv;
  const file = resolve(ROOT, "workspace", "worker-token");
  try {
    const saved = readFileSync(file, "utf8").trim();
    if (saved.length >= 16) return saved;
  } catch {
    /* generate below */
  }
  const generated = randomBytes(24).toString("hex");
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, generated, { encoding: "utf8", mode: 0o600 });
  } catch {
    /* ephemeral token still works for this process */
  }
  return generated;
}

function csv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function positiveInt(value: string | undefined, fallback: number, min = 1, max = 1_000_000): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

/** Verified keyless free models on Kilo AI Gateway (200 req/hour/IP, no key). */
export const FREE_MODELS = [
  "upstage/solar-mini-4-5-free",
  "nvidia/nemotron-3.5-lightning:free",
  "scaledown/toolcall-fast:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "z-ai/glm-5.3:free",
  "recursive/flint-v1.1:free",
  "stealth/glyph-cluster",
  "nvidia/nemotron-3.5-super-vl:free",
  "openrouter/free",
  "kilo-auto/free",
] as const;

const extraFreeModels = csv(process.env.FREE_EXTRA_MODELS).filter(
  (model) => !(FREE_MODELS as readonly string[]).includes(model),
);

const providerId = process.env.OPENAI_MODEL ? "openai" : "kado";

export const config = {
  root: ROOT,
  /** Bind 0.0.0.0 to accept real LAN worker PCs. Default stays loopback-only. */
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 8787),
  /** Token LAN worker PCs authenticate with (never exposed to the browser). */
  workerToken: workerToken(),

  apiKey,
  baseUrl: (process.env.KADO_BASE_URL ?? "https://api.kado.so/v1").replace(/\/+$/, ""),
  model: process.env.KADO_MODEL ?? "kado",
  /** What the `kado` alias actually resolves to on Kado Standard (Dec 2026 docs). */
  providerId,
  modelLabel:
    (process.env.KADO_MODEL ?? "kado") === "kado"
      ? "Kado Standard · DeepSeek-V4.1-Flash-1017"
      : `Kado · ${process.env.KADO_MODEL}`,
  installId: process.env.INSTALL_ID ?? "cadoboard-local",

  /** No Kado key, or DRY_MODE=1, means the board runs on canned responses. */
  dry: process.env.DRY_MODE === "1" || apiKey.length === 0,

  dirs: {
    agents: resolve(ROOT, "agents"),
    subagents: resolve(ROOT, "subagents"),
    workspace: resolve(ROOT, "workspace"),
    runs: resolve(ROOT, "runs"),
    archive: resolve(ROOT, "archive"),
    webDist: resolve(ROOT, "web/dist"),
    /** Persisted per-subagent model selections. */
    subagentModels: resolve(ROOT, "workspace", "subagent-models.json"),
    /** Persisted per-chip model routing overrides. */
    agentModels: resolve(ROOT, "workspace", "agent-models.json"),
    /** Local persisted chat history (append-only conversation snapshots). */
    chatLog: resolve(ROOT, "archive", "chats.jsonl"),
    /** Recent local build folders chosen in Board Chat. */
    folders: resolve(ROOT, "workspace", "folders.json"),
    /** Legitimate free-tier offers found by research (no secrets stored). */
    offers: resolve(ROOT, "workspace", "offers.json"),
    /** Scoped autonomy grants (exec/install/network per project). */
    permissions: resolve(ROOT, "workspace", "permissions.json"),
    /** Append-only command audit trail. */
    audit: resolve(ROOT, "workspace", "audit.jsonl"),
    /** Self-improvement backlog + worktrees. */
    backlog: resolve(ROOT, "workspace", "backlog.json"),
    selfRoot: resolve(ROOT, "workspace", "self"),
  },

  /**
   * Kado's published per-user limits are 60 RPM, 5 concurrent, 1,000 requests
   * and 2M effective tokens per UTC day. The board keeps a small safety margin.
   */
  limits: {
    rpm: 55,
    active: 5,
    dailyRequests: 1000,
    dailyTokens: 1_950_000,
  },

  /** Optional OpenAI-compatible secondary provider. Dormant without a key + model. */
  openai: {
    apiKey: openaiKey,
    baseUrl: (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
    model: openaiModel,
    enabled: openaiKey.length > 0 && openaiModel.length > 0,
    /** Comma-separated chip ids that should use OpenAI instead of Kado. */
    chips: csv(process.env.OPENAI_CHIPS).map((chip) => chip.toLowerCase()),
    limits: {
      rpm: positiveInt(process.env.OPENAI_RPM, 30, 1, 600),
      active: positiveInt(process.env.OPENAI_ACTIVE, 3, 1, 100),
      dailyRequests: positiveInt(process.env.OPENAI_DAILY_REQUESTS, 500, 1, 1_000_000),
      dailyTokens: positiveInt(process.env.OPENAI_DAILY_TOKENS, 2_000_000, 1000, 1_000_000_000),
    },
  },

  /** Anonymous free pool via Kilo AI Gateway. */
  free: {
    enabled: process.env.FREE_ENABLED !== "0",
    baseUrl: (process.env.FREE_BASE_URL ?? "https://ai-gateway.kilo.ai/api/v1").replace(/\/+$/, ""),
    /** Optional: Kilo allows anonymous access to its free models. */
    apiKey: (process.env.KILO_API_KEY ?? "").trim(),
    limitHour: positiveInt(process.env.FREE_LIMIT_HOUR, 150, 1, 200),
    limitActive: positiveInt(process.env.FREE_ACTIVE, 3, 1, 20),
    maxTokens: positiveInt(process.env.FREE_MAX_TOKENS, 520, 64, 4096),
    timeoutMs: positiveInt(process.env.FREE_TIMEOUT_MS, 45_000, 1000, 120_000),
    models: [...FREE_MODELS, ...extraFreeModels] as string[],
    mayTrain: true,
  },

  /**
   * Thinking mode. Each iteration plans, dispatches units, then a critic scores
   * the evidence against the goal and BIOS criteria. Below the pass bar the
   * critic's gaps become the next attempt's refined briefs. Hard caps keep the
   * loop bounded by the PSU and the attempt budget.
   */
  think: {
    maxAttempts: positiveInt(process.env.THINK_MAX_ATTEMPTS, 4, 1, 8),
    passScore: positiveInt(process.env.THINK_PASS_SCORE, 80, 40, 100),
    /** Let the NIC run a live web-research step before planning when needed. */
    research: process.env.THINK_RESEARCH !== "0",
    /** One web-research call per attempt at most; hard per-run cap. */
    researchCallsPerRun: positiveInt(process.env.THINK_RESEARCH_CALLS, 2, 0, 4),
    /** How long the main waits for a LAN worker to claim/return a unit. */
    workerClaimMs: positiveInt(process.env.WORKER_CLAIM_MS, 20_000, 1000, 120_000),
    workerTaskMs: positiveInt(process.env.WORKER_TASK_MS, 90_000, 5000, 600_000),
    /** A worker with no heartbeat for this long shows offline. */
    workerOfflineMs: positiveInt(process.env.WORKER_OFFLINE_MS, 45_000, 5000, 600_000),
  },

  tickMs: 1200,
} as const;

/* ------------------------- autonomy: bench + self ------------------------- */

const autonomyLevels = ["ask", "project", "self", "idle"] as const;
const rawAutonomy = (process.env.AUTONOMY ?? "self").trim().toLowerCase();

export const configExtra = {
  /**
   * How much the board may do without asking. "self" = full autonomy inside a
   * granted project folder (exec, install, network); anything outside it asks.
   */
  autonomy: (autonomyLevels as readonly string[]).includes(rawAutonomy)
    ? (rawAutonomy as (typeof autonomyLevels)[number])
    : "self",

  /** The TEST BENCH: real command execution with an allowlist and audit trail. */
  bench: {
    enabled: process.env.BENCH_ENABLED !== "0",
    timeoutMs: positiveInt(process.env.BENCH_TIMEOUT_MS, 60_000, 1000, 600_000),
    maxOutput: positiveInt(process.env.BENCH_MAX_OUTPUT, 8_000, 500, 60_000),
    allowNetwork: process.env.BENCH_NETWORK !== "0",
    allowInstall: process.env.BENCH_INSTALL !== "0",
    allowScripts: process.env.BENCH_INSTALL_SCRIPTS !== "0",
    /** Commands a single run may execute before it must stop and report. */
    maxCommands: positiveInt(process.env.BENCH_MAX_COMMANDS, 12, 1, 60),
  },

  /** Per-run guards so a stuck loop cannot burn the whole daily budget. */
  run: {
    tokenBudget: positiveInt(process.env.RUN_TOKEN_BUDGET, 60_000, 5_000, 1_000_000),
    maxMs: positiveInt(process.env.RUN_MAX_MS, 600_000, 30_000, 3_600_000),
    /** Stop when two attempts gain less than this many critic points. */
    stallDelta: positiveInt(process.env.RUN_STALL_DELTA, 5, 0, 100),
  },

  /** Idle self-improvement: audit the repo, work in a worktree, queue a diff. */
  self: {
    enabled: process.env.SELF_ENABLED !== "0",
    auto: process.env.SELF_AUTO !== "0",
    /** Never merge automatically unless explicitly enabled. */
    apply: process.env.SELF_APPLY === "1",
    idleMinutes: positiveInt(process.env.SELF_IDLE_MINUTES, 15, 1, 1440),
    maxRunsDay: positiveInt(process.env.SELF_MAX_RUNS_DAY, 3, 0, 50),
    maxTokensDay: positiveInt(process.env.SELF_MAX_TOKENS_DAY, 200_000, 0, 5_000_000),
  },
} as const;

export type Config = typeof config;
