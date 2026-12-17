import Fastify from "fastify";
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
  `  gateway  ${config.dry ? "dry mode (no key)" : `${config.baseUrl} · ${config.model}`}`,
  `  ui       http://localhost:5173  (dev)  ·  http://${config.host}:${config.port}  (built)`,
  "",
].join("\n");

console.log(banner);

const shutdown = () => {
  sim.dispose();
  void app.close().then(() => process.exit(0));
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
