import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { OffersView, OfferView } from "../../shared/types.ts";
import { config } from "./config.ts";

/**
 * Legitimate ways to give PC components model access.
 *
 * Two sources feed this list:
 *   1. A curated catalog of public free tiers that either work keyless (the
 *      Kilo free pool), are the board's primary rail (Kado), or speak the
 *      OpenAI-compatible protocol the dormant OpenAI rail already understands
 *      (set OPENAI_BASE_URL + OPENAI_API_KEY + OPENAI_MODEL + restart).
 *   2. Live web research through the NIC chip (Kado's built-in lookup) that
 *      scans public provider pages for current free tiers.
 *
 * This module never collects, requests, stores or reuses anyone's API key.
 * Keys stay in the operator's own .env on the PC that uses them. The UI only
 * ever learns whether access is configured — never a credential.
 */

interface OfferDef {
  id: string;
  name: string;
  kind: "keyless" | "free-tier";
  url: string;
  signup?: string;
  envVars?: string[];
  models: string[];
  limits?: string;
  notes: string;
  source: "catalog" | "research";
  /** Which configured rail satisfies this offer. */
  configuredBy?: "free" | "kado";
  /** For OpenAI-compatible offers: host that must appear in OPENAI_BASE_URL. */
  baseUrl?: string;
  host?: string;
}

const OPENAI_COMPAT_ENV = ["OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODEL"];

const CATALOG: OfferDef[] = [
  {
    id: "kilo-free",
    name: "Kilo AI Gateway — keyless free models",
    kind: "keyless",
    url: "https://ai-gateway.kilo.ai",
    models: [...config.free.models],
    limits: "~200 requests/hour per IP at the gateway; CadoBoard self-caps at 150/h and 3 in flight.",
    notes:
      "No signup and no key. Free models may log or train on prompts — the board redacts key-like strings before sending. Disable with FREE_ENABLED=0.",
    source: "catalog",
    configuredBy: "free",
  },
  {
    id: "kado",
    name: "Kado Standard — primary rail",
    kind: "free-tier",
    url: "https://kado.so",
    signup: "https://kado.so",
    envVars: ["KADO_API_KEY"],
    models: ["Kado Standard · DeepSeek-V4.1-Flash-1017"],
    limits: "60 RPM · 5 concurrent · 1,000 requests/day · 2M tokens/day (board keeps a safety margin).",
    notes:
      "Sign up yourself, put your own KADO_API_KEY in .env on the main PC, restart. Never paste or share a key with anyone else.",
    source: "catalog",
    configuredBy: "kado",
  },
  {
    id: "openrouter",
    name: "OpenRouter — :free models",
    kind: "free-tier",
    url: "https://openrouter.ai/models?max_price=0",
    signup: "https://openrouter.ai/keys",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://openrouter.ai/api/v1",
    host: "openrouter.ai",
    models: ["any model id ending in :free"],
    limits: "Per-account free-model rate limits.",
    notes:
      "OpenAI-compatible. Use your own OpenRouter key with OPENAI_BASE_URL=https://openrouter.ai/api/v1 on the dormant OpenAI rail. :free models may be logged/trained on unless you change the account privacy setting.",
    source: "catalog",
  },
  {
    id: "groq",
    name: "Groq — free tier",
    kind: "free-tier",
    url: "https://console.groq.com/docs/rate-limits",
    signup: "https://console.groq.com/keys",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    models: ["Llama / Qwen / Kimi models served by Groq"],
    limits: "Free tier rate limits depend on the model.",
    notes:
      "OpenAI-compatible and very fast. Set OPENAI_BASE_URL=https://api.groq.com/openai/v1 with your own Groq key and a Groq model id.",
    source: "catalog",
  },
  {
    id: "gemini",
    name: "Google Gemini API — free tier",
    kind: "free-tier",
    url: "https://ai.google.dev/gemini-api/docs/rate-limits",
    signup: "https://aistudio.google.com/apikey",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    host: "generativelanguage.googleapis.com",
    models: ["Gemini flash / flash-lite models with a free tier in your region"],
    limits: "Free tier has per-minute and per-day limits that vary by model and region.",
    notes:
      "Has an OpenAI-compatible endpoint. Create your own key in AI Studio, set OPENAI_BASE_URL to the compatibility URL above.",
    source: "catalog",
  },
  {
    id: "mistral",
    name: "Mistral La Plateforme — free experimental tier",
    kind: "free-tier",
    url: "https://docs.mistral.ai/deployment/laplateforme/tier/",
    signup: "https://console.mistral.ai/api-keys",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://api.mistral.ai/v1",
    host: "api.mistral.ai",
    models: ["Mistral small / open-weight models"],
    limits: "Free tier is rate-limited (~1 request/second).",
    notes:
      "OpenAI-compatible. The free tier may use your data for training — do not send secrets. Set OPENAI_BASE_URL=https://api.mistral.ai/v1.",
    source: "catalog",
  },
  {
    id: "cerebras",
    name: "Cerebras Cloud — free tier",
    kind: "free-tier",
    url: "https://inference-docs.cerebras.ai/support/rate-limits",
    signup: "https://cloud.cerebras.ai",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://api.cerebras.ai/v1",
    host: "api.cerebras.ai",
    models: ["Llama / Qwen models served by Cerebras"],
    limits: "Free tier: daily token allowance with per-minute rate limits.",
    notes:
      "OpenAI-compatible. Create your own key in Cerebras Cloud, then set OPENAI_BASE_URL=https://api.cerebras.ai/v1.",
    source: "catalog",
  },
  {
    id: "github-models",
    name: "GitHub Models — free prototyping rate limits",
    kind: "free-tier",
    url: "https://docs.github.com/en/github-models",
    signup: "https://github.com/settings/tokens",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://models.github.ai/inference",
    host: "models.github.ai",
    models: ["OpenAI, Meta, Mistral and other models on GitHub Models"],
    limits: "Low per-minute and per-request limits on the free tier.",
    notes:
      "Create a fine-grained GitHub personal token with the models:read permission. OpenAI-compatible at https://models.github.ai/inference.",
    source: "catalog",
  },
  {
    id: "cloudflare-workers-ai",
    name: "Cloudflare Workers AI — free daily allocation",
    kind: "free-tier",
    url: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    signup: "https://dash.cloudflare.com/profile/api-tokens",
    envVars: OPENAI_COMPAT_ENV,
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1",
    host: "api.cloudflare.com",
    models: ["Workers AI text models within the free daily neuron allocation"],
    limits: "Daily free neuron allocation; resets each day (UTC).",
    notes:
      "OpenAI-compatible endpoint includes your Cloudflare account id in the URL. Use your own token and account id.",
    source: "catalog",
  },
];

function normalizeUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!/^https:\/\//i.test(value)) return undefined;
  try {
    const parsed = new URL(value);
    if (!parsed.hostname.includes(".")) return undefined;
    return parsed.toString().slice(0, 300);
  } catch {
    return undefined;
  }
}

function text(raw: unknown, max: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
  return cleaned || undefined;
}

function sanitizeResearchOffers(raw: unknown): OfferDef[] {
  if (!Array.isArray(raw)) return [];
  const out: OfferDef[] = [];
  for (const entry of raw.slice(0, 12)) {
    if (!entry || typeof entry !== "object") continue;
    const input = entry as Record<string, unknown>;
    const name = text(input.name, 80);
    const url = normalizeUrl(input.url);
    if (!name || !url) continue;
    const baseUrl = normalizeUrl(input.baseUrl);
    let host: string | undefined;
    if (baseUrl) {
      try {
        host = new URL(baseUrl).hostname;
      } catch {
        host = undefined;
      }
    }
    const models = Array.isArray(input.models)
      ? input.models
          .map((model) => text(model, 80))
          .filter((model): model is string => Boolean(model))
          .slice(0, 6)
      : [];
    out.push({
      id: `found-${hash(`${name}:${url}`)}`,
      name,
      kind: input.requiresKey === false || input.kind === "keyless" ? "keyless" : "free-tier",
      url,
      signup: normalizeUrl(input.signup),
      envVars: baseUrl ? OPENAI_COMPAT_ENV : undefined,
      baseUrl,
      host,
      models,
      limits: text(input.limits, 200),
      notes:
        text(input.notes, 400) ??
        "Found by public web research. Verify the terms and limits on the provider's official page before signing up. Never share keys.",
      source: "research",
    });
  }
  return out;
}

function hash(value: string): string {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = (h * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

interface Persisted {
  lastResearchAt?: number;
  offers?: OfferDef[];
}

export class OfferStore {
  private researched: OfferDef[] = [];
  private lastResearchAt?: number;
  private researching = false;
  private researchError?: string;

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Persisted;
      const saved = Array.isArray(raw?.offers) ? raw.offers : [];
      // Re-sanitize on load: only whitelisted public metadata is kept.
      this.researched = saved
        .map((entry) => ({
          id: text(entry?.id, 60) ?? `found-${hash(JSON.stringify(entry ?? {}))}`,
          name: text(entry?.name, 80) ?? "",
          kind: entry?.kind === "keyless" ? ("keyless" as const) : ("free-tier" as const),
          url: normalizeUrl(entry?.url) ?? "",
          signup: normalizeUrl(entry?.signup),
          envVars: Array.isArray(entry?.envVars)
            ? entry.envVars.map((value) => text(value, 40)).filter((value): value is string => Boolean(value))
            : undefined,
          models: Array.isArray(entry?.models)
            ? entry.models.map((value) => text(value, 80)).filter((value): value is string => Boolean(value))
            : [],
          limits: text(entry?.limits, 200),
          notes: text(entry?.notes, 400) ?? "",
          source: "research" as const,
          baseUrl: normalizeUrl(entry?.baseUrl),
          host: text(entry?.host, 120),
        }))
        .filter((entry) => entry.name && entry.url && !CATALOG.some((known) => sameHost(known, entry)));
      this.researched = this.dedupe(this.researched);
      this.lastResearchAt = typeof raw?.lastResearchAt === "number" ? raw.lastResearchAt : undefined;
    } catch {
      this.researched = [];
    }
  }

  private dedupe(entries: OfferDef[]): OfferDef[] {
    const seen = new Set<string>();
    const out: OfferDef[] = [];
    for (const entry of entries) {
      const key = `${entry.url.replace(/\/+$/, "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
    return out;
  }

  private configured(offer: OfferDef): boolean {
    if (offer.configuredBy === "free") return config.free.enabled && config.free.models.length > 0;
    if (offer.configuredBy === "kado") return !config.dry;
    if (offer.host && config.openai.enabled) {
      return config.openai.baseUrl.toLowerCase().includes(offer.host.toLowerCase());
    }
    return false;
  }

  private toView(offer: OfferDef): OfferView {
    return {
      id: offer.id,
      name: offer.name,
      kind: offer.kind,
      url: offer.url,
      ...(offer.signup ? { signup: offer.signup } : {}),
      ...(offer.envVars ? { envVars: [...offer.envVars] } : {}),
      ...(offer.baseUrl ? { baseUrl: offer.baseUrl } : {}),
      models: [...offer.models],
      ...(offer.limits ? { limits: offer.limits } : {}),
      notes: offer.notes,
      source: offer.source,
      configured: this.configured(offer),
    } as OfferView & { baseUrl?: string };
  }

  view(): OffersView {
    return {
      offers: [...CATALOG, ...this.researched].map((offer) => this.toView(offer)),
      ...(this.lastResearchAt ? { lastResearchAt: this.lastResearchAt } : {}),
      researching: this.researching,
      ...(this.researchError ? { researchError: this.researchError } : {}),
    };
  }

  private async persist(): Promise<void> {
    try {
      await mkdir(dirname(this.path), { recursive: true });
      await writeFile(
        this.path,
        JSON.stringify({ lastResearchAt: this.lastResearchAt, offers: this.researched }, null, 2),
        "utf8",
      );
    } catch {
      /* persistence is best-effort; offers stay in memory */
    }
  }

  /**
   * Run one bounded public-web research turn through the supplied caller and
   * merge any new official free tiers into the list. No secrets are involved.
   */
  async research(run: (prompt: string) => Promise<string>): Promise<{ ok: boolean; added: number; reason?: string }> {
    if (this.researching) return { ok: false, added: 0, reason: "research already running" };
    if (config.dry) {
      return {
        ok: false,
        added: 0,
        reason: "live web research needs a Kado key (the board is in dry mode) — the curated catalog is still available",
      };
    }
    this.researching = true;
    this.researchError = undefined;
    try {
      const known = [...CATALOG, ...this.researched].map((offer) => `${offer.name} — ${offer.url}`).join("\n");
      const prompt = [
        "Research task: find CURRENT legitimate free-tier API access for LLM inference that a developer can sign up for themselves.",
        "Use public web lookup. Only official provider pages, docs or pricing pages. Do not include leaked, shared, resold or scraped API keys or credentials, and do not suggest account-creation automation.",
        "Already known (skip these):",
        known,
        "",
        "Return ONLY JSON of the shape:",
        '{"offers":[{"name":"Provider — plan","url":"https://official-docs-or-pricing-page","signup":"https://official-signup-or-key-page","baseUrl":"https://.../v1 (only if it has an OpenAI-compatible endpoint)","models":["example-model-id"],"limits":"short factual limit summary","notes":"one short sentence: what the operator must do and any privacy caveat","requiresKey":true}]}',
      ].join("\n");
      const raw = await run(prompt);
      const parsed = extractJson(raw);
      const found = sanitizeResearchOffers(parsed?.offers);
      let added = 0;
      for (const offer of found) {
        if (
          this.researched.some((entry) => entry.url === offer.url) ||
          CATALOG.some((entry) => sameHost(entry, offer))
        ) {
          continue;
        }
        this.researched.push(offer);
        added += 1;
      }
      this.researched = this.dedupe(this.researched).slice(-24);
      this.lastResearchAt = Date.now();
      await this.persist();
      if (added === 0 && found.length === 0) {
        this.researchError = "research returned no parseable offers — kept the existing list";
      }
      return { ok: true, added };
    } catch (error) {
      const reason = (error as Error).message.slice(0, 300);
      this.researchError = reason;
      return { ok: false, added: 0, reason };
    } finally {
      this.researching = false;
    }
  }
}

function sameHost(a: OfferDef, b: OfferDef): boolean {
  if (a.host && b.host && a.host.toLowerCase() === b.host.toLowerCase()) return true;
  return a.url.replace(/\/+$/, "").toLowerCase() === b.url.replace(/\/+$/, "").toLowerCase();
}

function extractJson(raw: string): { offers?: unknown } | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  const attempts: string[] = [cleaned];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenced) attempts.push(fenced[1]);
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) attempts.push(cleaned.slice(first, last + 1));
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* try next shape */
    }
  }
  return null;
}
