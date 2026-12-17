import type { PsuStatus, PsuView } from "../../shared/types.ts";
import { config } from "./config.ts";
import { sleep } from "./util.ts";

export class BudgetError extends Error {
  constructor(
    message: string,
    readonly reason: "requests" | "tokens" | "wait",
  ) {
    super(message);
    this.name = "BudgetError";
  }
}

export interface GovernorLimits {
  readonly rpm: number;
  readonly active: number;
  readonly dailyRequests: number;
  readonly dailyTokens: number;
}

/**
 * PSU: the board's power supply. Every Kado inference call draws from it, and
 * when the rail sags the whole board throttles instead of melting down.
 *
 * A second instance can meter the optional OpenAI provider with its own limits,
 * so OpenAI usage never eats Kado's daily quota.
 */
export class Governor {
  private stamps: number[] = [];
  private active = 0;
  private requestsToday = 0;
  private tokensToday = 0;
  private day = today();
  private status: PsuStatus;

  constructor(
    private readonly onChange: (view: PsuView) => void,
    private readonly limits: GovernorLimits = config.limits,
    private readonly dry = config.dry,
  ) {
    this.status = dry ? "dry" : "ok";
  }

  view(): PsuView {
    this.rollDay();
    this.trimWindow();
    return {
      status: this.status,
      rpm: this.stamps.length,
      limitRpm: this.limits.rpm,
      active: this.active,
      limitActive: this.limits.active,
      requestsToday: this.requestsToday,
      requestBudget: this.limits.dailyRequests,
      tokensToday: this.tokensToday,
      tokenBudget: this.limits.dailyTokens,
    };
  }

  async acquire(): Promise<void> {
    if (this.dry) {
      this.requestsToday += 1;
      this.emit();
      return;
    }

    for (let attempt = 0; attempt < 240; attempt += 1) {
      this.rollDay();
      this.trimWindow();

      if (this.requestsToday >= this.limits.dailyRequests) {
        this.status = "exhausted";
        this.emit();
        throw new BudgetError("daily request budget exhausted", "requests");
      }
      if (this.tokensToday >= this.limits.dailyTokens) {
        this.status = "exhausted";
        this.emit();
        throw new BudgetError("daily token budget exhausted", "tokens");
      }
      if (this.active >= this.limits.active) {
        this.setStatus("throttled");
        await sleep(200);
        continue;
      }
      if (this.stamps.length >= this.limits.rpm) {
        this.setStatus("throttled");
        await sleep(500);
        continue;
      }

      this.stamps.push(Date.now());
      this.active += 1;
      this.requestsToday += 1;
      this.setStatus("ok");
      return;
    }

    throw new BudgetError("waited too long for a power rail", "wait");
  }

  release(tokens: number): void {
    this.active = Math.max(0, this.active - 1);
    if (Number.isFinite(tokens) && tokens > 0) this.tokensToday += Math.round(tokens);
    this.emit();
  }

  private setStatus(status: PsuStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emit();
  }

  private emit(): void {
    this.onChange(this.view());
  }

  private trimWindow(): void {
    const cutoff = Date.now() - 60_000;
    if (this.stamps.length === 0) return;
    this.stamps = this.stamps.filter((stamp) => stamp >= cutoff);
  }

  private rollDay(): void {
    const current = today();
    if (current === this.day) return;
    this.day = current;
    this.requestsToday = 0;
    this.tokensToday = 0;
    this.status = this.dry ? "dry" : "ok";
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}
