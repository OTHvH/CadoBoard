import type { LogLevel } from "../../shared/types.ts";
import type { Blackboard } from "./blackboard.ts";
import type { ScopedFolder } from "./folders.ts";
import { config } from "./config.ts";

export interface ToolContext {
  agentId: string;
  blackboard: Blackboard;
  log: (level: LogLevel, text: string) => void;
  /** Present only during build-in-folder runs; all paths stay inside root. */
  folder?: ScopedFolder;
  writePeripheral: (input: {
    name: string;
    role: string;
    brief: string;
  }) => Promise<string>;
  /** Ask another chip a question and wait for its answer. */
  askAgent: (target: string, question: string) => Promise<string>;
  /** Hand a small self-contained task to a keyless free subagent. */
  delegate: (worker: string, task: string) => Promise<string>;
  /** Execute one command through the TEST BENCH (folder runs only). */
  run?: (input: {
    cmd: string;
    args?: string[];
    timeoutMs?: number;
    net?: boolean;
    cwd?: string;
  }) => Promise<string>;
  /** Pause the run and ask the operator for a capability or a decision. */
  requestCapability?: (input: {
    kind: "exec" | "install" | "network" | "input" | "env" | "write";
    need: string;
    reason: string;
    detail?: string;
  }) => Promise<string>;
  askUser?: (input: { question: string; options?: string[] }) => Promise<string>;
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
  ask_agent: {
    type: "function",
    function: {
      name: "ask_agent",
      description:
        "Send a direct question to another chip on the bus (e.g. 'ram', 'gpu', 'nic', 'chipset', 'psu', 'clock') and get its answer back before you finish.",
      parameters: {
        type: "object",
        properties: {
          agent: { type: "string", description: "Target chip id." },
          question: { type: "string", description: "One focused question, under 40 words." },
        },
        required: ["agent", "question"],
      },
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
  delegate: {
    type: "function",
    function: {
      name: "delegate",
      description:
        "Delegate a small self-contained task to a keyless free subagent model outside the Kado budget. Workers: scout (facts), summarizer (compress), toolsmith (tool/JSON checks), critic (find gaps), planner (ordered steps), drafter (short prose), reasoner (trade-offs), coder (small code), generalist (anything), router (triage). Put all needed context in task; workers cannot see the blackboard and cannot use tools.",
      parameters: {
        type: "object",
        properties: {
          worker: { type: "string", description: "Subagent id, e.g. scout, critic, coder." },
          task: {
            type: "string",
            description: "Self-contained task with all needed context, under 90 words.",
          },
        },
        required: ["worker", "task"],
      },
    },
  },
  request_capability: {
    type: "function",
    function: {
      name: "request_capability",
      description:
        "Ask the operator for something you cannot do yet: run a command, install packages, use the network, or supply a value/env var. The run pauses and the operator sees an approve/deny card. Use this instead of guessing or looping.",
      parameters: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: ["exec", "install", "network", "input", "env", "write"],
          },
          need: { type: "string", description: "Short label, e.g. 'network access for collector/index.js'." },
          reason: { type: "string", description: "Why it is needed and what you will do with it." },
          detail: { type: "string", description: "Command, path or env var name involved. Never a secret value." },
        },
        required: ["kind", "need", "reason"],
      },
    },
  },
  ask_user: {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Ask the operator one clarifying question when the request is genuinely ambiguous. The run pauses until they answer. Do not use it for things you can verify yourself.",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "One focused question." },
          options: {
            type: "array",
            items: { type: "string" },
            description: "Optional short answer choices.",
          },
        },
        required: ["question"],
      },
    },
  },
};

/** Tools every chip may call regardless of its manifest. */
export function alwaysToolsFor(): any[] {
  return [DEFINITIONS.request_capability, DEFINITIONS.ask_user].filter(Boolean);
}

export function toolsFor(names: string[]): any[] {
  return names.map((name) => DEFINITIONS[name]).filter(Boolean);
}

/** Folder build tools, appended to every chip's tool list during folder runs. */
const FOLDER_DEFINITIONS: any[] = [
  {
    type: "function",
    function: {
      name: "list_files",
      description:
        "List files and folders inside the active build folder. Use it before editing or to verify what exists.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Optional subfolder relative to the active folder. Omit for the folder root.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a UTF-8 text file inside the active build folder so you can edit or verify it.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "File path relative to the active folder, e.g. index.html or src/app.js.",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description:
        "Create or overwrite a file inside the active build folder. path is relative to the folder root; content is the complete file content (not a snippet or diff). Parent folders are created automatically.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "File path relative to the active folder, e.g. index.html or src/app.js.",
          },
          content: {
            type: "string",
            description: "The complete UTF-8 file content to write.",
          },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run",
      description:
        "Run a real command in the active build folder through the TEST BENCH and see its exit code and output. Allowed: node <file>, node --check <file>, npm install, npm run <script>, npm test, npx --no-install <bin>, python <file>, and read-only git. Use it to verify your work instead of claiming it works.",
      parameters: {
        type: "object",
        properties: {
          cmd: { type: "string", description: "node, npm, npx, python or git." },
          args: {
            type: "array",
            items: { type: "string" },
            description: "Arguments, e.g. [\"--check\", \"collector/index.js\"].",
          },
          cwd: { type: "string", description: "Optional subfolder inside the project." },
          timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 60000)." },
          net: { type: "boolean", description: "True only if this command needs the network." },
          reason: { type: "string", description: "One line: what you are verifying." },
        },
        required: ["cmd"],
      },
    },
  },
];

export function folderToolsFor(): any[] {
  return FOLDER_DEFINITIONS;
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

    case "ask_agent": {
      const target = String(args.agent ?? "").trim().toLowerCase();
      const question = String(args.question ?? "").trim();
      if (!target || !question) return "rejected: agent and question are required";
      return ctx.askAgent(target, question);
    }

    case "broadcast": {
      const text = String(args.text ?? "").trim();
      if (!text) return "rejected: text is required";
      ctx.log("bus", text);
      return "broadcast";
    }

    case "delegate": {
      const worker = String(args.worker ?? "").trim().toLowerCase();
      const task = String(args.task ?? "").trim();
      if (!worker || !task) return "rejected: worker and task are required";
      return ctx.delegate(worker, task);
    }

    case "run": {
      if (!ctx.run) return "rejected: the test bench is only available in a project folder";
      const cmd = String(args.cmd ?? "").trim();
      if (!cmd) return "rejected: cmd is required";
      const rawArgs = Array.isArray(args.args) ? args.args.map((entry: unknown) => String(entry)) : [];
      const timeoutMs = Number(args.timeoutMs);
      const net = args.net === true;
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      try {
        return await ctx.run({
          cmd,
          args: rawArgs,
          ...(Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
          ...(net ? { net: true } : {}),
          ...(cwd ? { cwd } : {}),
        });
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    }

    case "request_capability": {
      if (!ctx.requestCapability) return "rejected: capability requests are unavailable";
      const kind = String(args.kind ?? "").trim().toLowerCase();
      const allowed = ["exec", "install", "network", "input", "env", "write"];
      if (!allowed.includes(kind)) return "rejected: kind must be one of exec, install, network, input, env, write";
      const need = String(args.need ?? "").trim();
      const reason = String(args.reason ?? "").trim();
      if (!need || !reason) return "rejected: need and reason are required";
      const detail = typeof args.detail === "string" ? args.detail.trim() : "";
      try {
        return await ctx.requestCapability({
          kind: kind as "exec" | "install" | "network" | "input" | "env" | "write",
          need,
          reason,
          ...(detail ? { detail } : {}),
        });
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    }

    case "ask_user": {
      if (!ctx.askUser) return "rejected: questions are unavailable";
      const question = String(args.question ?? "").trim();
      if (!question) return "rejected: question is required";
      const options = Array.isArray(args.options)
        ? args.options.map((entry: unknown) => String(entry)).filter(Boolean).slice(0, 6)
        : [];
      try {
        return await ctx.askUser({ question, ...(options.length ? { options } : {}) });
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    }

    case "list_files": {
      if (!ctx.folder) return "rejected: no build folder is selected";
      const target = String(args.path ?? args.dir ?? args.folder ?? "");
      try {
        return await ctx.folder.list(target);
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    }

    case "read_file": {
      if (!ctx.folder) return "rejected: no build folder is selected";
      const target = String(args.path ?? args.file ?? args.filename ?? "").trim();
      if (!target) return "rejected: path is required";
      try {
        return await ctx.folder.read(target);
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    }

    case "write_file": {
      if (!ctx.folder) return "rejected: no build folder is selected";
      const target = String(
        args.path ?? args.file ?? args.filename ?? args.rel_path ?? "",
      ).trim();
      if (!target) return "rejected: path is required";
      if (typeof args.content !== "string") return "rejected: content must be a string";
      try {
        const written = await ctx.folder.write(target, args.content, config.dry);
        ctx.blackboard.set("build:files", ctx.folder.files().join(", "), ctx.agentId);
        ctx.log("info", `${ctx.agentId} write_file ${written.path} (${written.bytes} bytes)`);
        return `wrote ${written.path} (${written.bytes} bytes)`;
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    }

    default:
      return `unknown tool: ${name}`;
  }
}
