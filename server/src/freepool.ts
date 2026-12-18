import type { FreePoolView } from "../../shared/types.ts";
import { config } from "./config.ts";
import { chat, type ChatOptions, type ChatResult } from "./llm.ts";
import { sleep } from "./util.ts";

export const FALLBACK_FREE_MODEL = "kilo-auto/free";

export interface FreePoolLimits {
  readonly limitHour: number;
  readonly limitActive: number;
}

/**
 * The keyless free pool. Anonymous calls to Kilo AI Gateway's free models are
 * metered here, completely separately from the Kado PSU: Kado's daily budget is
 * never touched by free subagent work.
 *
 * Kilo allows ~200 requests/hour per IP for free models and its free models
 * may train on prompts, so the board keeps a safety cap and warns the operator.
 */
export class FreePool {
  private stamps: number[] = [];
  private active = 0;
  private requestsTotal = 0;
  private tokensTotal = 0;
  private lastError?: string;

  constructor(
    private readonly onChange: (view: FreePoolView) => void,
    private readonly limits: FreePoolLimits = {
      limitHour: config.free.limitHour,
      limitActive: config.free.limitActive,
    },
    private readonly dry = config.dry,
  ) {}

  view(): FreePoolView {
    this.trim();
    return {
      enabled: config.free.enabled,
      dry: this.dry,
      requestsHour: this.stamps.length,
      limitHour: config.free.enabled ? this.limits.limitHour : 0,
      requestsTotal: this.requestsTotal,
      tokensTotal: this.tokensTotal,
      active: this.active,
      limitActive: this.limits.limitActive,
      models: [...config.free.models],
      mayTrain: config.free.mayTrain,
      lastError: this.lastError,
    };
  }

  private trim(): void {
    const cutoff = Date.now() - 60 * 60 * 1000;
    if (this.stamps.length === 0) return;
    this.stamps = this.stamps.filter((stamp) => stamp >= cutoff);
  }

  /** Reserve one free-pool slot; throws when disabled or over the hourly cap. */
  private async acquire(): Promise<void> {
    if (!config.free.enabled) throw new Error("free pool disabled (FREE_ENABLED=0)");

    for (let attempt = 0; attempt < 120; attempt += 1) {
      this.trim();
      if (this.stamps.length >= this.limits.limitHour) {
        throw new Error(`free pool hourly cap reached (${this.limits.limitHour}/h)`);
      }
      if (this.active < this.limits.limitActive) {
        this.stamps.push(Date.now());
        this.active += 1;
        this.requestsTotal += 1;
        this.onChange(this.view());
        return;
      }
      await sleep(150);
    }
    throw new Error("free pool busy — waited too long for a slot");
  }

  private release(tokens: number): void {
    this.active = Math.max(0, this.active - 1);
    if (Number.isFinite(tokens) && tokens > 0) this.tokensTotal += Math.round(tokens);
    this.onChange(this.view());
  }

  private fail(message: string): void {
    this.lastError = message.slice(0, 300);
    this.onChange(this.view());
  }

  /** One metered free-model chat call. Returns the provider's ChatResult. */
  async invoke(opts: ChatOptions): Promise<ChatResult> {
    await this.acquire();
    let res: ChatResult | undefined;
    try {
      res = await chat({
        ...opts,
        provider: "free",
        model: opts.model ?? FALLBACK_FREE_MODEL,
        maxTokens: Math.min(opts.maxTokens ?? config.free.maxTokens, config.free.maxTokens),
      });
      return res;
    } catch (error) {
      this.fail((error as Error).message);
      throw error;
    } finally {
      this.release(res?.tokens ?? 0);
    }
  }

  /**
   * Run a plain prompt on a free model (used by subagents, which do not use
   * tools). If the selected model fails for a model-specific reason, retry
   * once on kilo-auto/free.
   */
  async complete(input: {
    model: string;
    system: string;
    task: string;
    workerId: string;
    workerName: string;
  }): Promise<{ text: string; tokens: number; model: string; actualModel: string; ms: number }> {
    const task = redactSecrets(input.task);
    const run = async (model: string) => {
      const started = Date.now();
      let res: ChatResult;
      try {
        res = await this.invoke({
          purpose: "work",
          model,
          maxTokens: config.free.maxTokens,
          temperature: 0.4,
          messages: [
            { role: "system", content: input.system },
            { role: "user", content: `TASK\n${task}` },
          ],
          meta: {
            agent: `sub:${input.workerId}`,
            agentName: input.workerName,
            brief: task,
            step: 0,
          },
        });
      } catch (error) {
        throw Object.assign(error as Error, { stage: "call" });
      }
      return {
        text: res.text.trim() || "(no output)",
        tokens: res.tokens,
        model,
        actualModel: res.model,
        ms: Date.now() - started,
      };
    };

    try {
      return await run(input.model);
    } catch (error) {
      const message = (error as Error).message;
      // Pool-level refusals (cap, disabled, busy) should not be retried.
      if (/free pool (disabled|hourly cap|busy)/i.test(message)) throw error;
      if (input.model === FALLBACK_FREE_MODEL) throw error;
      this.fail(message);
      try {
        return await run(FALLBACK_FREE_MODEL);
      } catch (fallbackError) {
        throw fallbackError;
      }
    }
  }
}

/** Free models are public: strip anything that looks like a key before sending. */
export function redactSecrets(text: string): string {
  let out = text;
  const keys = [config.apiKey, config.openai.apiKey, config.free.apiKey].filter(
    (key) => typeof key === "string" && key.length >= 8,
  );
  for (const key of keys) out = out.split(key).join("[redacted]");
  return out
    .replace(/\b(?:sk|pk|kado|xpl|gsk|kilo)[_-][A-Za-z0-9_-]{10,}\b/gi, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, "Bearer [redacted]");
}
