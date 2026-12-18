/**
 * CadoBoard worker PC agent.
 *
 * Runs on a second (or third…) PC on the same LAN. It registers its
 * components (CPU/RAM/NIC/GPU/PSU) with the main PC, long-polls for units of
 * work, runs them with its own keyless free model (or its own Kado key), and
 * posts the result back. It never receives, stores or forwards API keys from
 * the main PC; only task text and component metadata cross the wire.
 *
 *   npm run worker -- http://192.168.1.10:8787 "Studio PC"
 *
 * Flags (`--main`, `--name`, `--token`, `--host`) also work when running via
 * `npx tsx server/src/worker.ts …`; the npm wrapper on newer npm versions
 * eats dashed flags, so positional main URL + name is the portable form.
 * The token comes from WORKER_TOKEN in the worker's .env or a copied
 * workspace/worker-token; the main PC must listen on the LAN (HOST=0.0.0.0).
 */
import os from "node:os";
import { config } from "./config.ts";
import { chat, chatLive } from "./llm.ts";
import { workerComponents } from "./workers.ts";

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const inline = process.argv.find((entry) => entry.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  return fallback;
}

const KNOWN_FLAGS = new Set(["main", "token", "name", "host"]);
const rawArgs = process.argv.slice(2);
const positionals: string[] = [];
for (let index = 0; index < rawArgs.length; index += 1) {
  const entry = rawArgs[index]!;
  if (entry.startsWith("--")) {
    const flag = entry.slice(2).split("=")[0];
    if (KNOWN_FLAGS.has(flag) && !entry.includes("=")) index += 1;
    continue;
  }
  positionals.push(entry);
}

const main = (
  arg("main", process.env.MAIN_URL ?? positionals[0] ?? "http://127.0.0.1:8787") ?? ""
).replace(/\/+$/, "");
const token = (arg("token", process.env.WORKER_TOKEN ?? config.workerToken) ?? "").trim();
const name = (
  arg("name", process.env.WORKER_NAME ?? positionals[1] ?? os.hostname()) ?? "Worker PC"
).trim();
const host = (arg("host", process.env.WORKER_HOST ?? os.hostname()) ?? "lan").trim();

if (!token) {
  console.error("No worker token. Set WORKER_TOKEN in .env or pass --token.");
  process.exit(1);
}

let pcId = "";

async function api(path: string, body: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${main}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-worker-token": token },
    body: JSON.stringify(body),
  });
  if (response.status === 401) {
    throw new Error("unauthorised — WORKER_TOKEN on this PC does not match the main PC");
  }
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(data.reason ?? `${response.status} ${response.statusText}`));
  return data;
}

interface ClaimedTask {
  id: string;
  brief: string;
  system: string;
  goalId?: string;
  goalText?: string;
}

const components = workerComponents();
const access = components.filter((component) => component.access && component.role !== "psu");

async function runTask(task: ClaimedTask): Promise<{
  taskId: string;
  ok: boolean;
  text: string;
  tokens: number;
  ms: number;
  model?: string;
  error?: string;
}> {
  const started = Date.now();
  try {
    if (access.length === 0) {
      throw new Error("this worker has no model access — enable the free pool (FREE_ENABLED=1) or add KADO_API_KEY to its .env");
    }
    const useFree = components[0]?.provider === "free";
    const model = components.find((component) => component.role === "cpu")?.model;
    const res = useFree
      ? await chatLive({
          purpose: "work",
          provider: "free",
          model,
          maxTokens: config.free.maxTokens,
          temperature: 0.4,
          messages: [
            { role: "system", content: task.system },
            {
              role: "user",
              content: [
                "ASSIGNED UNIT — executed on a worker PC on the LAN",
                task.brief,
                ...(task.goalText ? ["", "OPERATOR GOAL", task.goalText] : []),
                "",
                "Reply with your result only.",
              ].join("\n"),
            },
          ],
          meta: { agent: "worker", brief: task.brief, goalText: task.goalText, step: 0 },
        })
      : await chat({
          purpose: "work",
          provider: "kado",
          maxTokens: 900,
          temperature: 0.4,
          messages: [
            { role: "system", content: task.system },
            {
              role: "user",
              content: [
                "ASSIGNED UNIT — executed on a worker PC on the LAN",
                task.brief,
                ...(task.goalText ? ["", "OPERATOR GOAL", task.goalText] : []),
                "",
                "Reply with your result only.",
              ].join("\n"),
            },
          ],
          meta: { agent: "worker", brief: task.brief, goalText: task.goalText, step: 0 },
        });
    return {
      taskId: task.id,
      ok: true,
      text: res.text.trim() || "(no output)",
      tokens: res.tokens,
      ms: Date.now() - started,
      model: res.model,
    };
  } catch (error) {
    return {
      taskId: task.id,
      ok: false,
      text: "",
      tokens: 0,
      ms: Date.now() - started,
      error: (error as Error).message.slice(0, 400),
    };
  }
}

function log(text: string): void {
  const stamp = new Date().toLocaleTimeString([], { hour12: false });
  console.log(`[${stamp}] ${text}`);
}

async function registerOnce(): Promise<number> {
  const registered = await api("/api/workers/register", {
    name,
    host,
    platform: `${process.platform} ${os.arch()} · node ${process.versions.node}`,
    components,
  });
  pcId = String(registered.id);
  const powered = components.every((component) => component.access);
  log(
    `registered as ${pcId} · ${components.length} components · ${powered ? "POWERED" : "INCOMPLETE (some components lack access)"}`,
  );
  return Math.max(2000, Number(registered.heartbeatMs) || 10_000);
}

async function mainLoop(): Promise<void> {
  log(`worker "${name}" connecting to ${main}`);
  const beatMs = await registerOnce();
  log(
    `components: ${components.map((component) => `${component.name}=${component.model}${component.access ? "" : " (no access)"}`).join(" · ")}`,
  );

  const beat = setInterval(() => {
    void api("/api/workers/heartbeat", { id: pcId }).catch((error) => {
      log(`heartbeat failed: ${(error as Error).message}`);
    });
  }, beatMs);

  for (;;) {
    try {
      const claimed = await api("/api/workers/claim", { id: pcId });
      const task = claimed.task as ClaimedTask | null;
      if (!task) continue;
      log(`task ${task.id}: ${task.brief.slice(0, 90)}`);
      const result = await runTask(task);
      await api("/api/workers/result", { id: pcId, ...result });
      log(
        result.ok
          ? `done ${task.id} · ${result.tokens} tok · ${result.ms}ms`
          : `failed ${task.id}: ${result.error}`,
      );
    } catch (error) {
      const message = (error as Error).message;
      log(`link error: ${message}`);
      if (/unauthorised/i.test(message)) {
        clearInterval(beat);
        process.exit(1);
      }
      if (/unknown worker/i.test(message)) {
        try {
          await registerOnce();
          continue;
        } catch (registerError) {
          log(`re-register failed: ${(registerError as Error).message}`);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

void mainLoop().catch((error) => {
  console.error(`worker failed: ${(error as Error).message}`);
  process.exit(1);
});
