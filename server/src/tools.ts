import type { LogLevel } from "../../shared/types.ts";
import type { Blackboard } from "./blackboard.ts";

export interface ToolContext {
  agentId: string;
  blackboard: Blackboard;
  log: (level: LogLevel, text: string) => void;
  writePeripheral: (input: {
    name: string;
    role: string;
    brief: string;
  }) => Promise<string>;
}

const DEFINITIONS: Record<string, any> = {
  write_peripheral: {
    type: "function",
    function: {
      name: "write_peripheral",
      description:
        "Fabricate a new peripheral agent and hot-plug it into a free PCIe slot. The file is written to the workspace, snapshotted, and the chip appears on the board immediately.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short chip name, e.g. 'Thermal Sensor'." },
          role: { type: "string", description: "What this chip does, in one sentence." },
          brief: { type: "string", description: "Why the board needs it right now." },
        },
        required: ["name", "role"],
      },
    },
  },
  note: {
    type: "function",
    function: {
      name: "note",
      description: "Write a durable note to the shared blackboard (RAM) under a short key.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
        },
        required: ["key", "value"],
      },
    },
  },
  read_blackboard: {
    type: "function",
    function: {
      name: "read_blackboard",
      description: "Read the current shared blackboard digest.",
      parameters: { type: "object", properties: {} },
    },
  },
  broadcast: {
    type: "function",
    function: {
      name: "broadcast",
      description: "Send a short message to every chip on the bus.",
      parameters: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
  },
};

export function toolsFor(names: string[]): any[] {
  return names.map((name) => DEFINITIONS[name]).filter(Boolean);
}

export async function runTool(
  name: string,
  args: Record<string, any>,
  ctx: ToolContext,
): Promise<string> {
  switch (name) {
    case "write_peripheral": {
      const chipName = String(args.name ?? "").trim();
      const role = String(args.role ?? "").trim();
      if (!chipName || !role) return "rejected: name and role are required";
      try {
        const slot = await ctx.writePeripheral({
          name: chipName,
          role,
          brief: String(args.brief ?? "").trim(),
        });
        ctx.log("info", `${ctx.agentId} fabricated ${chipName} in ${slot}`);
        return `peripheral written to ${slot}`;
      } catch (error) {
        return `failed: ${(error as Error).message}`;
      }
    }

    case "note": {
      const key = String(args.key ?? "").trim();
      const value = String(args.value ?? "").trim();
      if (!key || !value) return "rejected: key and value are required";
      ctx.blackboard.set(`note:${key}`, value, ctx.agentId);
      return "noted";
    }

    case "read_blackboard":
      return ctx.blackboard.digest(2000);

    case "broadcast": {
      const text = String(args.text ?? "").trim();
      if (!text) return "rejected: text is required";
      ctx.log("bus", text);
      return "broadcast";
    }

    default:
      return `unknown tool: ${name}`;
  }
}
