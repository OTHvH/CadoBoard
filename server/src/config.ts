import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = dirname(fileURLToPath(import.meta.url));

/** Repository root, regardless of which folder npm ran the script from. */
export const ROOT = resolve(srcDir, "../..");

loadEnv({ path: resolve(ROOT, ".env") });

const apiKey = (process.env.KADO_API_KEY ?? "").trim();

export const config = {
  root: ROOT,
  host: "127.0.0.1",
  port: Number(process.env.PORT ?? 8787),

  apiKey,
  baseUrl: (process.env.KADO_BASE_URL ?? "https://api.kado.so/v1").replace(/\/+$/, ""),
  model: process.env.KADO_MODEL ?? "kado",
  installId: process.env.INSTALL_ID ?? "cadoboard-local",

  /** No key, or DRY_MODE=1, means the board runs on canned responses. */
  dry: process.env.DRY_MODE === "1" || apiKey.length === 0,

  dirs: {
    agents: resolve(ROOT, "agents"),
    workspace: resolve(ROOT, "workspace"),
    runs: resolve(ROOT, "runs"),
    webDist: resolve(ROOT, "web/dist"),
  },

  limits: {
    rpm: 30,
    active: 4,
    dailyRequests: 800,
    dailyTokens: 800_000,
  },

  tickMs: 1200,
  maxRounds: 4,
} as const;

export type Config = typeof config;
