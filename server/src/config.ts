import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = dirname(fileURLToPath(import.meta.url));

/** Repository root, regardless of which folder npm ran the script from. */
export const ROOT = resolve(srcDir, "../..");

loadEnv({ path: resolve(ROOT, ".env") });

const apiKey = (process.env.KADO_API_KEY ?? "").trim();
const openaiKey = (process.env.OPENAI_API_KEY ?? "").trim();
const openaiModel = (process.env.OPENAI_MODEL ?? "").trim();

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
  host: "127.0.0.1",
  port: Number(process.env.PORT ?? 8787),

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

  tickMs: 1200,
  maxRounds: 4,
} as const;

export type Config = typeof config;
