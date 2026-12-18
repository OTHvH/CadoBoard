import Fastify from "fastify";
import { timingSafeEqual } from "node:crypto";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import type { ClientMessage, ServerEvent } from "../../shared/types.ts";
import { config } from "./config.ts";
import { Simulation } from "./orchestrator.ts";
import { RunLog } from "./runlog.ts";

const app = Fastify({ logger: false });
const sockets = new Set<any>();
const runlog = new RunLog(config.dirs.runs);

const broadcast = (event: ServerEvent): void => {
  const payload = JSON.stringify(event);
  for (const socket of sockets) {
    if (socket.readyState !== 1) continue;
    try {
      socket.send(payload);
    } catch {
      sockets.delete(socket);
    }
  }
};

const sim = new Simulation((event) => {
  broadcast(event);
  runlog.write(event);
});

await app.register(websocket);

app.get("/api/state", async () => sim.snapshot());

app.post("/api/goal", async (request, reply) => {
  const body = request.body as { text?: string } | undefined;
  const result = sim.submitGoal(String(body?.text ?? ""));
  if (!result.ok) return reply.code(409).send({ ok: false, reason: result.reason });
  return { ok: true };
});

app.post("/api/chat", async (request, reply) => {
  const body = request.body as
    | { conversationId?: string; message?: string; folder?: string | null; thinking?: boolean }
    | undefined;
  // An explicit `folder` (even empty string to clear it) sets the build target
  // (the project chat scope); omitting the field keeps the conversation's folder.
  const hasFolder = !!body && Object.prototype.hasOwnProperty.call(body, "folder");
  const hasThinking = !!body && Object.prototype.hasOwnProperty.call(body, "thinking");
  const result = await sim.chat(
    body?.conversationId ? String(body.conversationId) : undefined,
    String(body?.message ?? ""),
    hasFolder ? String(body?.folder ?? "") : undefined,
    hasThinking ? body?.thinking !== false : undefined,
  );
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.post("/api/chat-mode", async (request, reply) => {
  const body = request.body as { conversationId?: string; thinking?: boolean } | undefined;
  const result = await sim.setChatThinking(
    String(body?.conversationId ?? ""),
    body?.thinking !== false,
  );
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.get("/api/chats", async (request) => {
  const query = request.query as { folder?: string } | undefined;
  const scope =
    query && query.folder !== undefined ? String(query.folder) : undefined;
  return { chats: sim.chatViews(scope), active: sim.snapshot().chatActive };
});

app.get("/api/folders", async () => ({ folders: sim.foldersView() }));

app.post("/api/folder", async (request, reply) => {
  const body = request.body as { path?: string } | undefined;
  const result = await sim.addFolder(String(body?.path ?? ""));
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.delete("/api/folder", async (request, reply) => {
  const body = request.body as { path?: string } | undefined;
  const query = request.query as { path?: string } | undefined;
  const result = await sim.removeFolder(String(body?.path ?? query?.path ?? ""));
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.post("/api/ask", async (request, reply) => {
  const body = request.body as { agent?: string; question?: string } | undefined;
  const result = await sim.ask(String(body?.agent ?? ""), String(body?.question ?? ""));
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.post("/api/extend", async (_request, reply) => {
  const result = sim.extend();
  if (!result.ok) return reply.code(409).send({ ok: false, reason: result.reason });
  return { ok: true };
});

app.post("/api/revert", async (request, reply) => {
  const body = request.body as { snapshotId?: string } | undefined;
  const result = await sim.revert(String(body?.snapshotId ?? ""));
  if (!result.ok) return reply.code(409).send({ ok: false, reason: result.reason });
  return { ok: true };
});

app.post("/api/reset", async () => {
  sim.reset();
  return { ok: true };
});

app.get("/api/archive", async (request) => {
  const query = request.query as {
    limit?: string;
    offset?: string;
    type?: string;
    q?: string;
    from?: string;
    to?: string;
  };
  const from = query.from !== undefined && query.from !== "" ? Number(query.from) : undefined;
  const to = query.to !== undefined && query.to !== "" ? Number(query.to) : undefined;
  return sim.archiveQuery({
    limit: Number(query.limit) || 400,
    offset: Number(query.offset) || 0,
    type: query.type,
    q: query.q,
    from: Number.isFinite(from) ? from : undefined,
    to: Number.isFinite(to) ? to : undefined,
  });
});

app.post("/api/agent-model", async (request, reply) => {
  const body = request.body as { agent?: string; model?: string } | undefined;
  const result = await sim.setAgentModel(String(body?.agent ?? ""), String(body?.model ?? ""));
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.post("/api/subagent-model", async (request, reply) => {
  const body = request.body as { worker?: string; model?: string } | undefined;
  const result = await sim.setSubagentModel(String(body?.worker ?? ""), String(body?.model ?? ""));
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

/* --------------------------- LAN worker PCs --------------------------- */

/** Constant-time check of the shared worker token header. Never echoed back. */
function workerAuthorized(request: { headers: Record<string, unknown> }): boolean {
  const raw = request.headers["x-worker-token"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.length === 0) return false;
  const offered = Buffer.from(value, "utf8");
  const expected = Buffer.from(config.workerToken, "utf8");
  return offered.length === expected.length && timingSafeEqual(offered, expected);
}

app.get("/api/pcs", async () => ({ pcs: sim.snapshot().pcs }));

app.post("/api/workers/register", async (request, reply) => {
  if (!workerAuthorized(request)) return reply.code(401).send({ ok: false, reason: "unauthorised" });
  const body = (request.body ?? {}) as {
    name?: string;
    host?: string;
    platform?: string;
    components?: unknown;
  };
  const result = sim.registerWorker({
    name: String(body.name ?? ""),
    host: typeof body.host === "string" ? body.host : undefined,
    platform: typeof body.platform === "string" ? body.platform : undefined,
    components: body.components,
  });
  if (!result.ok) return reply.code(400).send(result);
  return result;
});

app.post("/api/workers/heartbeat", async (request, reply) => {
  if (!workerAuthorized(request)) return reply.code(401).send({ ok: false, reason: "unauthorised" });
  const body = request.body as { id?: string } | undefined;
  if (!sim.workerHeartbeat(String(body?.id ?? ""))) {
    return reply.code(404).send({ ok: false, reason: "unknown worker — re-register" });
  }
  return { ok: true };
});

app.post("/api/workers/claim", async (request, reply) => {
  if (!workerAuthorized(request)) return reply.code(401).send({ ok: false, reason: "unauthorised" });
  const body = request.body as { id?: string } | undefined;
  const task = await sim.workerClaim(String(body?.id ?? ""));
  if (task === undefined) return reply.code(404).send({ ok: false, reason: "unknown worker — re-register" });
  return { ok: true, task };
});

app.post("/api/workers/result", async (request, reply) => {
  if (!workerAuthorized(request)) return reply.code(401).send({ ok: false, reason: "unauthorised" });
  const body = (request.body ?? {}) as Record<string, unknown>;
  const accepted = sim.workerResult(String(body.id ?? ""), body);
  if (!accepted) return reply.code(404).send({ ok: false, reason: "unknown worker or task" });
  return { ok: true };
});

/* ------------------------- free-tier offers ------------------------- */

app.get("/api/offers", async () => sim.offersView());

app.post("/api/offers/research", async (_request, reply) => {
  const result = await sim.researchOffers();
  if (!result.ok) return reply.code(409).send(result);
  return result;
});

app.get("/ws", { websocket: true }, (connection) => {
  const socket: any = (connection as any).socket ?? connection;
  sockets.add(socket);

  socket.send(JSON.stringify({ type: "hello", state: sim.snapshot() } satisfies ServerEvent));

  socket.on("message", (raw: any) => {
    let message: ClientMessage;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    handle(message);
  });

  const drop = () => sockets.delete(socket);
  socket.on("close", drop);
  socket.on("error", drop);
});

function handle(message: ClientMessage): void {
  switch (message.type) {
    case "goal": {
      const result = sim.submitGoal(String(message.text ?? ""));
      if (!result.ok) console.log(`[goal rejected] ${result.reason}`);
      break;
    }
    case "extend": {
      const result = sim.extend();
      if (!result.ok) console.log(`[extend rejected] ${result.reason}`);
      break;
    }
    case "revert":
      void sim.revert(String(message.snapshotId ?? ""));
      break;
    case "reset":
      sim.reset();
      break;
    case "ping":
      break;
  }
}

if (existsSync(config.dirs.webDist)) {
  await app.register(fastifyStatic, { root: config.dirs.webDist });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api") || request.url.startsWith("/ws")) {
      return reply.code(404).send({ ok: false, reason: "not found" });
    }
    return reply.sendFile("index.html");
  });
}

await sim.init();
await app.listen({ port: config.port, host: config.host });

const banner = [
  "",
  "  ┌─────────────────────────────────────────────┐",
  "  │  C A D O B O A R D                          │",
  "  │  agents on a bus, rendered as silicon       │",
  "  └─────────────────────────────────────────────┘",
  "",
  `  server   http://${config.host}:${config.port}`,
  `  gateway  ${config.dry ? "dry mode (no key)" : `${config.baseUrl} · ${config.modelLabel}`}`,
  `  free     ${config.free.enabled ? `${config.free.models.length} keyless models via ${config.free.baseUrl}` : "disabled"}`,
  `  openai   ${config.openai.enabled ? `routed chips: ${config.openai.chips.join(", ") || "(none — pick in UI)"}` : "dormant (add OPENAI_API_KEY + OPENAI_MODEL to .env)"}`,
  `  archive  ${config.dirs.archive}/events.jsonl`,
  `  chats    ${config.dirs.chatLog} (local, append-only)`,
  `  folders  ${config.dirs.folders} (recent build folders)`,
  `  offers   ${config.dirs.offers} (free-tier research, no secrets)`,
  `  lan      bind ${config.host}:${config.port}${config.host === "127.0.0.1" ? " (loopback only — set HOST=0.0.0.0 to accept LAN workers)" : ""}`,
  `  workers  token ${process.env.WORKER_TOKEN ? "from WORKER_TOKEN env" : "generated in workspace/worker-token"} · run on another PC: npm run worker -- http://<this-pc-ip>:${config.port} "Worker PC"`,
  `  ui       http://localhost:5173  (dev)  ·  http://${config.host}:${config.port}  (built)`,
  "",
].join("\n");

console.log(banner);

const shutdown = () => {
  sim.dispose();
  void sim.flush().finally(() => {
    void app.close().then(() => process.exit(0));
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
