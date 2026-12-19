import { config } from "./config.ts";
import { dryScaffold } from "./scaffold.ts";
import { sleep } from "./util.ts";

export type ProviderName = "kado" | "openai" | "free";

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
  /** Provider that actually served the request. */
  provider: ProviderName;
  /** Model name the provider reported serving. */
  model: string;
}

export type Purpose = "bios" | "plan" | "work" | "critic" | "research" | "brief";

export interface ChatOptions {
  purpose: Purpose;
  messages: any[];
  tools?: any[];
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  /** Force a specific tool on the first step. */
  toolChoice?: string;
  /** Allow Kado's built-in web lookup for this call (Kado provider only). */
  web?: boolean;
  /** Provider to use (defaults to kado). */
  provider?: ProviderName;
  /** Model override for this call (used by the free pool / routed chips). */
  model?: string;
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
  return liveChat(opts, opts.provider ?? "kado");
}

/**
 * Live-only call, used by worker PCs whose keyless free pool must run even
 * though they have no Kado key on that machine. Never returns canned output.
 */
export async function chatLive(opts: ChatOptions): Promise<ChatResult> {
  return liveChat(opts, opts.provider ?? "kado");
}

interface ResolvedProvider {
  name: ProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

function resolveProvider(opts: ChatOptions): ResolvedProvider {
  const provider = opts.provider ?? "kado";

  if (provider === "free") {
    return {
      name: "free",
      baseUrl: config.free.baseUrl,
      apiKey: config.free.apiKey,
      model: opts.model ?? "kilo-auto/free",
      timeoutMs: config.free.timeoutMs,
    };
  }

  if (provider === "openai") {
    if (!config.openai.enabled) {
      throw new LlmError(
        "openai provider is not configured — set OPENAI_API_KEY and OPENAI_MODEL in .env",
        400,
      );
    }
    return {
      name: "openai",
      baseUrl: config.openai.baseUrl,
      apiKey: config.openai.apiKey,
      model: opts.model ?? config.openai.model,
      timeoutMs: 90_000,
    };
  }

  return {
    name: "kado",
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    timeoutMs: 90_000,
  };
}

async function liveChat(opts: ChatOptions, providerName: ProviderName): Promise<ChatResult> {
  const started = Date.now();
  const provider = resolveProvider({ ...opts, provider: providerName });
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: opts.messages,
  };

  if (provider.name === "openai") {
    // OpenAI reasoning models prefer max_completion_tokens and may reject temperature.
    body.max_completion_tokens = opts.maxTokens ?? 900;
  } else {
    body.temperature = opts.temperature ?? 0.6;
    body.max_tokens = opts.maxTokens ?? 900;
  }

  if (provider.name === "kado") body.safety_identifier = config.installId;
  if (opts.tools?.length) body.tools = opts.tools;
  if (opts.json && provider.name !== "free") body.response_format = { type: "json_object" };
  if (opts.toolChoice && opts.tools?.length) {
    body.tool_choice = { type: "function", function: { name: opts.toolChoice } };
  }

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  if (provider.name === "kado") {
    // Board control turns stay deterministic; gathering chips may search the web.
    headers["x-kado-web-search"] = opts.web ? "on" : "off";
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), provider.timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const reason = (error as Error).name === "AbortError"
      ? `timed out after ${Math.round(provider.timeoutMs / 1000)}s`
      : (error as Error).message;
    throw new LlmError(`${provider.name} network error: ${reason}`);
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new LlmError(
      `${provider.name} gateway ${res.status}: ${detail.slice(0, 320)}`,
      res.status,
    );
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
    text: textOf(choice.content),
    tokens: Number(data?.usage?.total_tokens ?? 0),
    toolCalls,
    rawToolCalls,
    ms: Date.now() - started,
    provider: provider.name,
    model: typeof data?.model === "string" && data.model ? data.model : provider.model,
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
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
  await sleep(350 + Math.random() * 650);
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
    provider: opts.provider ?? "kado",
    model: opts.model ?? config.model,
    ms: Date.now() - started,
  };
}

function dryAnswer(opts: ChatOptions): { text: string; toolCalls: ToolCall[] } {
  const meta = opts.meta ?? {};

  if (opts.purpose === "bios") {
    const goal = String(meta.goal ?? "the operator goal");
    const folder = meta.folder === true;
    if (folder) {
      return {
        text: JSON.stringify({
          summary: `Local scaffold plan for "${goal}"`,
          criteria: [
            "Files in the folder implement the requested experience end to end",
            "The reply lists what was actually written and how to open it",
          ],
          tasks: [
            {
              id: "t1",
              title: "Scaffold index.html",
              agent: "gpu",
              brief: `Create index.html — the page structure and UI shell for: ${goal}. Use write_file.`,
            },
            {
              id: "t2",
              title: "Implement app.js",
              agent: "chipset",
              brief: `Create app.js — the working interactive logic for: ${goal}. Use write_file.`,
            },
            {
              id: "t3",
              title: "Add style.css and README.md",
              agent: "ram",
              brief: `Create style.css and README.md for: ${goal}. Use write_file.`,
            },
          ],
        }),
        toolCalls: [],
      };
    }
    return {
      text: JSON.stringify({
        summary: `Goal parsed and mapped onto the board: ${goal}`,
        criteria: [
          `The answer directly addresses: ${goal}`,
          "Key claims are grounded in the board's research or work notes",
        ],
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

  if (opts.purpose === "brief") {
    const raw = String(meta.text ?? "the request").replace(/\s+/g, " ").trim();
    const folder = meta.folder === true;
    return {
      text: JSON.stringify({
        brief: [
          `Goal: ${raw}`,
          `Deliverable: a complete, verified result${folder ? " written into the selected project folder" : ""}.`,
          "Acceptance: the board checks the result against its criteria; code is actually run; lists and facts appear in the reply.",
          "Non-goals: no invented credentials, no leaked keys, no signup automation.",
        ].join("\n"),
        questions: [],
        policy: /keys?|scrape|login/i.test(raw)
          ? "Only keyless or free-tier public APIs are collected; no leaked keys and no automated signups."
          : "",
      }),
      toolCalls: [],
    };
  }

  if (opts.purpose === "plan") {
    if (meta.retry === true) {
      const gaps: string[] = Array.isArray(meta.gaps) ? meta.gaps.map(String) : [];
      return {
        text: JSON.stringify({
          rationale: "Compose a retry unit that targets the critic's gaps.",
          next: [
            {
              agent: "cpu",
              title: "Close critic gaps",
              brief: `Address the critic's gaps with concrete, verified evidence: ${gaps.join("; ") || "restate the result and check it against the goal"}`,
            },
          ],
        }),
        toolCalls: [],
      };
    }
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

  if (opts.purpose === "research") {
    return {
      text: JSON.stringify({
        summary:
          "Dry mode has no live web lookup; using the local catalog of legitimate free tiers. Nothing was scraped.",
        offers: [],
      }),
      toolCalls: [],
    };
  }

  if (opts.purpose === "critic") {
    const attempt = Number(meta.attempt ?? 1);
    const criteria: string[] = Array.isArray(meta.criteria) ? meta.criteria.map(String) : [];
    const passScore = Number(meta.passScore ?? 80);
    const folder = meta.folder === true;
    const buildFiles: string[] = Array.isArray(meta.buildFiles) ? meta.buildFiles.map(String) : [];
    const notes: string[] = Array.isArray(meta.notes) ? meta.notes.map(String) : [];
    const passed = attempt >= 2;
    const score = passed ? 90 : 55;
    let result = passed
      ? `Board consensus after ${attempt} attempt(s): ${notes.slice(-3).join(" / ") || "criteria checked"}`
      : "";
    if (passed && folder) {
      result =
        buildFiles.length > 0
          ? `Dry mode wrote starter files: ${buildFiles.join(", ")}. Existing files were skipped.`
          : "Dry mode can create starter files in a new folder. It cannot edit an existing project.";
    }
    return {
      text: JSON.stringify({
        pass: passed,
        score,
        result,
        criteria,
        gaps: passed
          ? []
          : [
              criteria[0] ?? "the answer does not yet directly satisfy the operator goal",
              "supporting steps are missing or unverified",
            ],
        next: passed
          ? []
          : [
              {
                agent: "nic",
                brief: `Re-check the goal against the criteria and close the gaps: ${criteria[0] ?? "answer the operator goal directly"}.`,
              },
            ],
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

  // Folder build: dry mode writes deterministic local scaffold files via write_file.
  const folder = meta.folder === true;
  if (folder) {
    const goalText = String(meta.goalText ?? meta.goal ?? meta.brief ?? "app");
    if (step === 0) {
      const scaffold = dryScaffold(goalText);
      const filenames = meta.agent === "gpu" ? ["index.html"]
        : meta.agent === "chipset" ? ["app.js"] : ["style.css", "README.md"];
      const picked = scaffold.filter((file) => filenames.includes(file.path));
      return {
        text: "",
        toolCalls: picked.map((file) => ({
          id: `call_${Math.random().toString(36).slice(2, 8)}`,
          name: "write_file",
          args: { path: file.path, content: file.content },
        })),
      };
    }
    const written: string[] = Array.isArray(meta.folderFiles) ? meta.folderFiles.map(String) : [];
    return {
      text:
        written.length > 0
          ? `Done: ${written.join(", ")} written in the build folder.`
          : "Done: build step complete.",
      toolCalls: [],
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
