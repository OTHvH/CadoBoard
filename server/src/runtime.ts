import type { ChatOptions, ChatResult } from "./llm.ts";
import type { AgentManifest } from "./registry.ts";
import { runTool, toolsFor, type ToolContext } from "./tools.ts";

export interface TaskResult {
  text: string;
  tokens: number;
  toolRuns: string[];
  ms: number;
}

/** Metering + provider wrapper for one chip's turns (Kado PSU, OpenAI, or free pool). */
export type ChatInvoker = (opts: ChatOptions) => Promise<ChatResult>;

const MAX_STEPS = 3;

/**
 * Runs one unit of work on one chip: a narrow context slice, a short tool
 * loop, and a single result written back to the bus.
 */
export async function runTask(opts: {
  manifest: AgentManifest;
  brief: string;
  context: string;
  invoke: ChatInvoker;
  tools: ToolContext;
  forceTool?: string;
  /** 0 = dispatched by CPU, 1 = answering a peer. Peers cannot recurse further. */
  depth?: number;
}): Promise<TaskResult> {
  const depth = opts.depth ?? 0;
  const started = Date.now();
  const messages: any[] = [
    { role: "system", content: opts.manifest.system },
    {
      role: "user",
      content: [
        "ASSIGNED UNIT",
        opts.brief,
        "",
        "BLACKBOARD SLICE",
        opts.context,
        "",
        "Reply with your result only. Use a tool only when it materially helps.",
      ].join("\n"),
    },
  ];

  const definitions = toolsFor(opts.manifest.tools).filter((definition) => {
    const name = definition.function.name;
    if (depth > 0 && (name === "ask_agent" || name === "delegate")) return false;
    return true;
  });
  let text = "";
  let tokens = 0;
  let fabricated = false;
  const toolRuns: string[] = [];

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const result = await opts.invoke({
      purpose: "work",
      messages,
      tools: definitions,
      maxTokens: 700,
      temperature: 0.5,
      web: opts.manifest.web,
      toolChoice: step === 0 ? opts.forceTool : undefined,
      meta: {
        agent: opts.manifest.id,
        agentName: opts.manifest.name,
        brief: opts.brief,
        tools: definitions,
        forceTool: step === 0 ? opts.forceTool : undefined,
        step,
        seed: opts.brief,
      },
    });

    tokens += result.tokens;
    if (result.text.trim()) text = result.text.trim();

    if (result.toolCalls.length === 0) break;

    messages.push({
      role: "assistant",
      content: result.text || null,
      tool_calls: result.rawToolCalls,
    });

    for (const call of result.toolCalls) {
      // One fabrication per cycle: a runaway tool loop must not fill every lane.
      if (call.name === "write_peripheral" && fabricated) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: "rejected: one peripheral per cycle — a slot was already filled",
        });
        continue;
      }

      const output = await runTool(call.name, call.args, opts.tools);
      toolRuns.push(call.name);
      if (call.name === "write_peripheral" && output.startsWith("peripheral written")) {
        fabricated = true;
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: output });
    }

    if (fabricated && !text) text = "Peripheral fabricated and hot-plugged.";
  }

  return {
    text: text || "(no output)",
    tokens,
    toolRuns,
    ms: Date.now() - started,
  };
}
