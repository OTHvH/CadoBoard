import { config } from "./config.ts";
import { sleep } from "./util.ts";

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface ChatResult {
  text: string;
  tokens: number;
  toolCalls: ToolCall[];
  /** Raw assistant tool_calls, needed to replay the exchange back to the model. */
  rawToolCalls: any[];
  ms: number;
}

export type Purpose = "bios" | "plan" | "synth" | "work";

export interface ChatOptions {
  purpose: Purpose;
  messages: any[];
  tools?: any[];
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  /** Force a specific tool on the first step. */
  toolChoice?: string;
  /** Allow the gateway's built-in web lookup for this call. */
  web?: boolean;
  /** Only read by the dry responder; ignored on live calls. */
  meta?: Record<string, any>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

export async function chat(opts: ChatOptions): Promise<ChatResult> {
  if (config.dry) return dryChat(opts);
  return liveChat(opts);
}

async function liveChat(opts: ChatOptions): Promise<ChatResult> {
  const started = Date.now();
  const body: Record<string, unknown> = {
    model: config.model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.6,
    max_tokens: opts.maxTokens ?? 900,
    safety_identifier: config.installId,
  };
  if (opts.tools?.length) body.tools = opts.tools;
  if (opts.json) body.response_format = { type: "json_object" };
  if (opts.toolChoice && opts.tools?.length) {
    body.tool_choice = { type: "function", function: { name: opts.toolChoice } };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);

  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
        // Board control turns stay deterministic; gathering chips may search the web.
        "x-kado-web-search": opts.web ? "on" : "off",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    throw new LlmError(`network error: ${(error as Error).message}`);
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new LlmError(`gateway ${res.status}: ${detail.slice(0, 300)}`, res.status);
  }

  const data: any = await res.json();
  const choice = data?.choices?.[0]?.message ?? {};
  const rawToolCalls: any[] = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
  const toolCalls: ToolCall[] = rawToolCalls.map((call: any, index: number) => ({
    id: call.id ?? `call_${index}`,
    name: call.function?.name ?? "unknown",
    args: safeParse(call.function?.arguments),
  }));

  return {
    text: typeof choice.content === "string" ? choice.content : "",
    tokens: Number(data?.usage?.total_tokens ?? 0),
    toolCalls,
    rawToolCalls,
    ms: Date.now() - started,
  };
}

function safeParse(value: unknown): Record<string, any> {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ */
/* Dry mode: a believable stand-in so the board is demoable with no key */
/* ------------------------------------------------------------------ */

async function dryChat(opts: ChatOptions): Promise<ChatResult> {
  const started = Date.now();
  await sleep(700 + Math.random() * 1200);
  const answer = dryAnswer(opts);
  const tokens = Math.round(
    (JSON.stringify(opts.messages).length + answer.text.length) / 4,
  );
  return {
    ...answer,
    tokens,
    rawToolCalls: answer.toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    })),
    ms: Date.now() - started,
  };
}

function dryAnswer(opts: ChatOptions): { text: string; toolCalls: ToolCall[] } {
  const meta = opts.meta ?? {};

  if (opts.purpose === "bios") {
    const goal = String(meta.goal ?? "the operator goal");
    return {
      text: JSON.stringify({
        summary: `Goal parsed and mapped onto the board: ${goal}`,
        tasks: [
          {
            id: "t1",
            title: "Pin the goal in working memory",
            agent: "ram",
            brief: `Summarise the operator goal and pin the three facts the board must not lose while working on: ${goal}`,
          },
          {
            id: "t2",
            title: "Model the visual structure",
            agent: "gpu",
            brief: `Describe how ${goal} decomposes into stages that could be drawn on a board diagram.`,
          },
          {
            id: "t3",
            title: "Audit the external interfaces",
            agent: "nic",
            brief: `List the external inputs and outputs ${goal} requires, and flag what is missing.`,
          },
        ],
      }),
      toolCalls: [],
    };
  }

  if (opts.purpose === "plan") {
    const remaining: any[] = meta.remaining ?? [];
    const next = remaining.slice(0, 2).map((task) => ({
      id: task.id,
      agent: task.agent,
      brief: task.brief,
    }));
    return {
      text: JSON.stringify({
        rationale:
          next.length > 0
            ? `Bus is idle; dispatching ${next.length} unit(s) to ${next.map((n) => n.agent).join(", ")}.`
            : "Queue is empty; holding the bus for synthesis.",
        next,
      }),
      toolCalls: [],
    };
  }

  if (opts.purpose === "synth") {
    const round = Number(meta.round ?? 1);
    const notes: string[] = meta.notes ?? [];
    const done = round >= 2 || notes.length >= 3;
    return {
      text: JSON.stringify({
        done,
        result: done
          ? `Board consensus after ${round} cycle(s): ${notes.slice(-3).join(" / ")}`
          : "Synthesis incomplete; another cycle is required.",
        rationale: done ? "All dispatched units reported back." : "More evidence needed.",
      }),
      toolCalls: [],
    };
  }

  // work
  const brief = String(meta.brief ?? "the assigned unit of work");
  const agent = String(meta.agentName ?? meta.agent ?? "unit");
  const step = Number(meta.step ?? 0);
  const wantsPeripheral =
    step === 0 &&
    (meta.forceTool === "write_peripheral" ||
      (Array.isArray(opts.tools) &&
        opts.tools.some((t: any) => t?.function?.name === "write_peripheral") &&
        /peripheral|extend|grow|new chip/i.test(brief)));

  if (wantsPeripheral) {
    const seed = String(meta.seed ?? "") + Date.now();
    const names = ["Thermal Sensor", "Trace Analyser", "Clock Divider", "Fan Controller", "Debug Probe"];
    const name = names[Math.abs(hash(seed)) % names.length];
    return {
      text: "",
      toolCalls: [
        {
          id: `call_${Math.random().toString(36).slice(2, 8)}`,
          name: "write_peripheral",
          args: {
            name,
            role: `A ${name.toLowerCase()} that reports one specialised reading to the bus each cycle.`,
            brief: `Fabricated by ${agent} to widen the board's sensing surface.`,
          },
        },
      ],
    };
  }

  return {
    text: `${agent} completed its unit. ${brief.slice(0, 180)} — result recorded on the blackboard, no faults raised.`,
    toolCalls: [],
  };
}

function hash(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = (h * 31 + value.charCodeAt(i)) | 0;
  return h;
}
