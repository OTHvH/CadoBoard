# CadoBoard

A motherboard where every chip is an AI agent, and every message between them is a visible packet on a copper trace.

You give the board a goal. The **BIOS** decomposes it into a task graph. **CPU0** dispatches units of work across the **bus**. **RAM** keeps the blackboard. **GPU**, **NIC**, **CHIPSET**, **PSU** and **CLOCK** each do one narrow job with only a slice of context. **PSU** rations the inference budget. And when the board needs a capability it doesn't have, the **NIC fabricates a new peripheral**, hot-plugs it into a free PCIe lane, and the board literally grows a new chip — with one-click rollback if it misbehaves.

Built on any OpenAI-compatible gateway; default is [Kado](https://kado.so) (`https://api.kado.so/v1`, model `kado`).

## Quick start

```bash
npm install
cp .env.example .env        # then paste your key into KADO_API_KEY
npm run dev                 # server :8787 + UI :5173
```

Open http://localhost:5173.

Single-port / production mode:

```bash
npm run build
npm start                   # serves the built UI on http://127.0.0.1:8787
```

**No key? It still runs.** Without `KADO_API_KEY` the board boots in *dry mode*: every agent call is answered locally by a believable stand-in, so the whole pipeline, the animations, self-extension and rollback are fully demoable with no network.

### Environment

| Variable | Default | Notes |
|---|---|---|
| `KADO_API_KEY` | — | Read by the local server only. Never shipped to the browser. |
| `KADO_BASE_URL` | `https://api.kado.so/v1` | Point at any OpenAI-compatible endpoint. |
| `KADO_MODEL` | `kado` | Model id sent to the gateway. |
| `INSTALL_ID` | `cadoboard-local` | Opaque per-user `safety_identifier` Kado asks for. No PII. |
| `PORT` | `8787` | Server port. |
| `DRY_MODE` | `0` | `1` forces local stand-ins even if a key is present. |

## Using the board

- **Goal bar** — type a goal, hit `RUN`. BIOS turns it into 2–4 tasks; the CPU then runs up to 4 cycles of *plan → dispatch → synthesise* until it reports done or the budget runs out.
- **Click any chip** → **INSPECTOR**: role, live state (`idle` / `busy` / `error`), current task, last result, tokens, requests, faults. The active goal and its final answer sit above the chip card.
- **CONSOLE** — every bus event, agent report, task graph and fault, colour-coded. Blue lines are bus broadcasts.
- **BOARD STATE** — free PCIe lanes, fabricated peripherals, and the workspace snapshot list with per-snapshot `REVERT`.
- **CACHE (RAM)** — the blackboard is the board's cache of recent data. Selecting **RAM** in the inspector (or opening **BOARD STATE**) shows what every chip has pinned, with author and timestamp.
- **ASK <chip>** — click any chip and ask it something directly from the inspector. The request enters through the NIC, the chip lights up on its trace, runs its own tool loop with the same budget and blackboard, and streams packets while it works. Answered chips can ask peers in turn.
- **Agents ask each other** — RAM, GPU, CHIPSET, PSU, CLOCK and NIC can call `ask_agent` mid-task: a visible `REQUEST` packet goes out, the peer lights up and answers, and a `RESPONSE` packet comes back. Peer questions cannot recurse further than one hop.
- **Live web lookup** — the NIC is marked `"web": true` in [`agents/nic.json`](agents/nic.json), which switches Kado's built-in web search on for its turns (`x-kado-web-search: on`). It can research current facts and public pages; it cannot log in to private sites like Facebook, and its prompt tells it to say so rather than fake results.
- **GROW BOARD** — dispatches the NIC to fabricate one new peripheral with a forced `write_peripheral` tool call. It snapshots the workspace, writes `workspace/peripherals/<id>.json`, re-enumerates the bus, and the chip appears in the next free lane. Two lanes exist; once both are full, roll one back to grow again.
- **RESET** — clears the blackboard and the active goal.

## The roster

| Chip | Role | Tools |
|---|---|---|
| **BIOS** | Turns the operator goal into a task graph (JSON). | — |
| **CPU0** | Plans each cycle, dispatches at most 2 units, synthesises the final answer (JSON). | `note` |
| **RAM** | Working memory / cache: pins the facts that must survive a cycle. | `note`, `read_blackboard`, `ask_agent` |
| **CHIPSET** | Bus router: ordering, retries, fault isolation. | `broadcast`, `note`, `ask_agent` |
| **GPU** | Visual cortex: turns state into structure a human can see. | `note`, `ask_agent` |
| **NIC** | External interfaces, live web lookup, peripheral fabrication. | `write_peripheral`, `note`, `broadcast`, `read_blackboard`, `ask_agent` |
| **PSU** | Budget reasoning (and the real governor below). | `note`, `ask_agent` |
| **CLOCK** | Ordering, timing, cycle boundaries. | `note`, `ask_agent` |

Agent prompts live in [`agents/`](agents) as plain JSON — edit a prompt, restart, done. Fabricated peripherals are written to `workspace/peripherals/` in the same format and loaded by the same registry.

## How it works

```
server/
  src/index.ts         Fastify + WebSocket, REST, static UI, SPA fallback
  src/orchestrator.ts  Simulation: clock, goal loop (decompose → plan → dispatch → synthesise),
                       self-extension, watchdog, revert
  src/runtime.ts       runTask(): narrow context + tool loop for one chip
  src/llm.ts           OpenAI-compatible client (+ dry-mode stand-in), strict JSON mode
  src/governor.ts      PSU: sliding-window RPM, concurrency, daily request/token budgets
  src/bus.ts           packets with latency; every packet is emitted to the UI
  src/blackboard.ts    RAM: shared key/value store + bounded digest for context slices
  src/registry.ts      loads agents/*.json + workspace/peripherals/*.json, validates, counts failures
  src/workspace.ts     allowlisted writes under workspace/, content snapshots, revert
  src/tools.ts         tool definitions + executor
  src/runlog.ts        every broadcast event appended to runs/<session>.jsonl

web/
  src/board/layout.ts  1600×900 board geometry, orthogonal trace routing
  src/board/Board.tsx  SVG motherboard: socket, DIMMs, chipset, ATX header, GPU, NIC, PCIe lanes
  src/board/Packets.tsx canvas particle layer: glowing packets ride the same routes as the traces
  src/panels/          Inspector, Console, BoardPanel
  src/lib/useBoard.ts  WebSocket client + event reducer

shared/types.ts        wire types used by both sides
```

**One brain, many hands.** The gateway's budget (Kado managed free tier: 30 RPM, 5 concurrent, 1,000 requests or 2M tokens per UTC day) makes "one LLM loop per chip" impossible. Instead each cycle costs one CPU plan call, at most two narrow worker calls, and one CPU synthesis call. The PSU governor queues and throttles at 30 RPM / 4 concurrent, soft-stops at 800 requests / 800k tokens per day, and surfaces the rail state in the header. When the rail sags, the board waits instead of dying.

**Strict JSON where it matters.** BIOS, plan and synthesis calls use `response_format: json_object`, which also means Kado skips its sponsored-offer injection on those turns. `x-kado-web-search: off` keeps worker turns deterministic.

**Self-extension, auto-applied with rollback.** Agents may only write under `workspace/peripherals/` (path is constructed server-side; the model only supplies name, role and brief). Every write is preceded by a snapshot of `workspace/`. A registry failure is counted; three consecutive manifest failures trip the watchdog, which restores the latest snapshot and re-enumerates. Any snapshot can also be reverted by hand from **BOARD STATE**.

## Limits & notes

- The daily counters reset at UTC midnight; restarting the server resets them too (they are in-memory). The JSONL run logs in `runs/` are the durable record.
- `runs/*.jsonl` and `workspace/.snapshots/` are gitignored.
- The key never reaches the browser: the UI only talks to the local server's `/api` and `/ws`.
- Live calls are non-streaming; the packet animation is driven by the bus, not by token streaming.

## Roadmap ideas

- Replay a recorded `runs/*.jsonl` session on the board with a scrubber.
- Let the GPU agent emit layout hints that actually rearrange chips.
- Swap the gateway per-agent (e.g. a stronger model for CPU, a flash model for peripherals).
