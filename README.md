# CadoBoard

A local visual motherboard where every chip is an AI agent, and every message between them is a visible packet on a copper trace.

You give the board a goal. The **BIOS** decomposes it into a task graph. **CPU0** dispatches units of work across the **bus**. **RAM** keeps the blackboard. **GPU**, **NIC**, **CHIPSET**, **PSU** and **CLOCK** each do one narrow job with only a slice of context. **PSU** rations the Kado inference budget. The **SUB** hub dispatches small off-budget tasks to a pool of keyless free models. And when the board needs a capability it doesn't have, the **NIC fabricates a new peripheral**, hot-plugs it into the free PCIe lane, and the board literally grows a new chip — with one-click rollback if it misbehaves.

Everything meaningful the board does is appended to the **NVMe archive** on **PCIE-1** (`archive/events.jsonl`), which survives restarts and has its own browsable page.

Built for Kado (`https://api.kado.so/v1`, model `kado`, which serves `Kado Standard · DeepSeek-V4.1-Flash-1017`).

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

**No key? It still runs.** Without `KADO_API_KEY` the board boots in *dry mode*: every agent call — including the free pool — is answered locally by a believable stand-in, so the whole pipeline, animations, self-extension, archive and rollback are fully demoable with no network.

### Environment

| Variable | Default | Notes |
|---|---|---|
| `KADO_API_KEY` | — | Read by the local server only. Never shipped to the browser. |
| `KADO_BASE_URL` | `https://api.kado.so/v1` | Primary gateway. |
| `KADO_MODEL` | `kado` | `kado` resolves to DeepSeek-V4.1-Flash-1017 on Kado Standard. |
| `INSTALL_ID` | `cadoboard-local` | Opaque per-user `safety_identifier` Kado asks for. No PII. |
| `PORT` | `8787` | Server port. |
| `DRY_MODE` | `0` | `1` forces local stand-ins for every provider. |
| `FREE_ENABLED` | `1` | Keyless free subagent pool via Kilo AI Gateway. `0` turns it off. |
| `FREE_BASE_URL` | `https://ai-gateway.kilo.ai/api/v1` | Anonymous free-model endpoint. |
| `FREE_LIMIT_HOUR` / `FREE_ACTIVE` | `150` / `3` | App-side hourly request cap and concurrency cap. |
| `FREE_MAX_TOKENS` / `FREE_TIMEOUT_MS` | `520` / `45000` | Per-call token cap and timeout. |
| `FREE_EXTRA_MODELS` | — | Comma-separated extra free model ids to add to the roster. |
| `KILO_API_KEY` | — | Optional, only for your own Kilo account. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | — | Optional secondary provider. Dormant until both are set. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | |
| `OPENAI_CHIPS` | — | Comma-separated chip ids routed to OpenAI by default. |
| `OPENAI_RPM`, `OPENAI_ACTIVE`, `OPENAI_DAILY_REQUESTS`, `OPENAI_DAILY_TOKENS` | `30`, `3`, `500`, `2,000,000` | OpenAI's own meter, separate from Kado's PSU. |

## Using the board

- **Goal bar** — type a goal, hit `RUN`. BIOS turns it into 2–4 tasks; the CPU then runs up to 4 cycles of *plan → dispatch → synthesise* until it reports done or the budget runs out. When the run ends, a result popup opens with the answer and a shortcut to the archived run.
- **Click any chip** → a **dossier popup** plus the synced **INSPECTOR**: role, live state, current task, last result, tokens, requests, faults, pins on RAM, recent bus traffic, model routing and an `ASK` box. The active goal and final answer sit above the chip card.
- **SUB hub** — click the SUB chip (or select it) to open the **Subagent Bay**: ten keyless free workers, their states, last results, live counters, per-worker model picker and per-worker ask boxes. Each call leaves `caller → SUB → caller` packets on the board.
- **PCIE-1 NVMe card** — click the storage card (or the topbar `NVMe` button) to open the **Cado Archive** page (`#/pcie-1`): persisted-entry counters, disk size, last write, type filters, full-text search, a clickable list of goal runs (click a run to isolate everything recorded while it ran), newest-first entries with expandable JSON.
- **PSU / topbar power** — click the PSU meter to open **Power & Routing**: Kado PSU meters, free-pool meters, OpenAI status, and a per-chip model routing table.
- **CONSOLE** — every bus event, agent report, task graph and fault, colour-coded. Blue lines are bus broadcasts.
- **BOARD STATE** — NVMe archive shortcut, free PCIe lanes, fabricated peripherals, and the workspace snapshot list with per-snapshot `REVERT`.
- **CACHE (RAM)** — the blackboard is the board's cache of recent data. Selecting **RAM** shows what every chip has pinned, with author and timestamp.
- **ASK \<chip\>** — ask any chip directly from its dossier or the inspector. The request enters through the NIC, the chip lights up, runs its own tool loop with the same budget and blackboard, and streams packets while it works. Answered chips can ask peers in turn. `POST /api/ask` also accepts `{ "agent": "sub:scout", "question": "…" }` to run one free worker directly.
- **Agents ask each other** — RAM, GPU, CHIPSET, PSU, CLOCK and NIC can call `ask_agent` mid-task: a visible `REQUEST` packet goes out, the peer lights up and answers, and a `RESPONSE` packet comes back. Peer questions cannot recurse further than one hop. RAM, GPU, CHIPSET, NIC, PSU and CLOCK can also call `delegate` to hand a small self-contained task to a free subagent worker (`scout`, `summarizer`, `toolsmith`, `critic`, `planner`, `drafter`, `reasoner`, `coder`, `generalist`, `router`).
- **Model routing** — every chip's dossier, the inspector and the Power modal carry a model picker: `Kado` (default), `OpenAI` (only when configured), or any free-pool model (`free:<model>`). Overrides persist to `workspace/agent-models.json` and apply from that chip's next call; free-pool rooms never consume Kado's daily budget. Subagent worker model choices persist to `workspace/subagent-models.json`.
- **Live web lookup** — the NIC is marked `"web": true` in [`agents/nic.json`](agents/nic.json), which switches Kado's built-in web search on for its turns (`x-kado-web-search: on`). It can research current facts and public pages; it cannot log in to private sites like Facebook, and its prompt tells it to say so rather than fake results.
- **GROW BOARD** — dispatches the NIC to fabricate one new peripheral with a forced `write_peripheral` tool call. It snapshots the workspace, writes `workspace/peripherals/<id>.json`, re-enumerates the bus, and the chip appears in the free lane (PCIE-2). Roll one back to grow again.
- **RESET** — clears the blackboard and the active goal.

## The roster

| Chip | Role | Tools |
|---|---|---|
| **BIOS** | Turns the operator goal into a task graph (JSON). | — |
| **CPU0** | Plans each cycle, dispatches at most 2 units, synthesises the final answer (JSON). | `note` |
| **RAM** | Working memory / cache: pins the facts that must survive a cycle. | `note`, `read_blackboard`, `ask_agent`, `delegate` |
| **GPU** | Visual cortex: turns state into structure a human can see. | `note`, `ask_agent`, `delegate` |
| **CHIPSET** | Bus router: ordering, retries, fault isolation. | `broadcast`, `note`, `ask_agent`, `delegate` |
| **NIC** | External interfaces, live web lookup, peripheral fabrication. | `write_peripheral`, `note`, `broadcast`, `read_blackboard`, `ask_agent`, `delegate` |
| **PSU** | Budget reasoning (and the real governor below). | `note`, `ask_agent`, `delegate` |
| **CLOCK** | Ordering, timing, cycle boundaries. | `note`, `ask_agent`, `delegate` |
| **SUB** | Synthetic hub in front of the keyless free worker pool. | dispatches subagent workers |

Agent prompts live in [`agents/`](agents) as plain JSON — edit a prompt, restart, done. Fabricated peripherals are written to `workspace/peripherals/` in the same format and loaded by the same registry. Free worker manifests live in [`subagents/`](subagents).

### Free subagent roster (keyless, verified with real tool calls)

| Worker | Default free model |
|---|---|
| `scout` | `upstage/solar-mini-4-5-free` |
| `summarizer` | `nvidia/nemotron-3.5-lightning:free` |
| `toolsmith` | `scaledown/toolcall-fast:free` |
| `critic` | `nvidia/nemotron-3-ultra-550b-a55b:free` |
| `planner` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` |
| `drafter` | `z-ai/glm-5.3:free` |
| `reasoner` | `recursive/flint-v1.1:free` |
| `coder` | `stealth/glyph-cluster` |
| `generalist` | `nvidia/nemotron-3.5-super-vl:free` |
| `router` | `kilo-auto/free` (plus `openrouter/free` selectable) |

The pool is a public, best-effort endpoint (~200 req/hour/IP; the board caps itself at 150/hour and 3 in flight, and retries once on `kilo-auto/free` if a specific model errors). Free models may log or train on prompts: the board only sends a worker's own system prompt plus the small task, strips key-like strings with `redactSecrets`, and shows a warning in the UI. Don't paste secrets into a free worker.

## How it works

```
server/
  src/index.ts         Fastify + WebSocket, REST, static UI, SPA fallback
  src/orchestrator.ts  Simulation: clock, goal loop (decompose → plan → dispatch → synthesise),
                       subagent hub, model routing, self-extension, watchdog, revert
  src/archive.ts       NVMe ArchiveStore: append-only archive/events.jsonl + tail query
  src/freepool.ts      FreePool: keyless worker calls, hourly/concurrency caps, redaction
  src/runtime.ts       runTask(): narrow context + tool loop for one chip (ChatInvoker)
  src/llm.ts           Provider-aware OpenAI-compatible client + dry-mode stand-in
  src/governor.ts      Metered rail: sliding-window RPM, concurrency, daily budgets
  src/bus.ts           packets with latency; every packet is emitted to the UI and archive
  src/blackboard.ts    RAM: shared key/value store + bounded digest for context slices
  src/registry.ts      loads agents/*.json, subagents/*.json + workspace/peripherals/*.json
  src/workspace.ts     allowlisted writes under workspace/, content snapshots, revert
  src/tools.ts         tool definitions + executor (incl. delegate)
  src/runlog.ts        every broadcast event appended to runs/<session>.jsonl

web/
  src/board/layout.ts    1600×900 board geometry, orthogonal trace routing
  src/board/Board.tsx    SVG motherboard: socket, DIMMs, chipset, ATX header, GPU, NIC, SUB hub, NVMe card, PCIe slot
  src/board/Packets.tsx  canvas particle layer: glowing packets ride the same routes as the traces
  src/components/        Modal, ModelSelect, SubagentBay, PsuMeter, CacheList
  src/panels/            Inspector, DetailModals (Agent dossier, Power, Goal), ArchivePage, Console, BoardPanel
  src/lib/useBoard.ts    WebSocket client + event reducer

shared/types.ts        wire types used by both sides
subagents/*.json       keyless free worker manifests
archive/events.jsonl   persisted local archive (gitignored, replayed on boot)
```

**One brain, many hands.** Kado's managed free tier publishes 60 RPM, 5 concurrent, 1,000 requests and 2M effective tokens per UTC day. The PSU governor keeps a safety margin: 55 RPM, 5 concurrent, 1,000 requests/day and 1,950,000 tokens/day, and surfaces the rail state in the header. Each cycle costs one CPU plan call, at most two narrow worker calls, and one CPU synthesis call. When the rail sags, the board waits instead of dying. Free-pool worker calls and OpenAI-routed chips run on their own separate meters and never touch the Kado PSU.

**Strict JSON where it matters.** BIOS, plan and synthesis calls ask for `response_format: json_object` on Kado/OpenAI (the free pool ignores that field and replies are still parsed tolerantly). `x-kado-web-search: off` keeps worker turns deterministic on Kado; only Kado receives Kado-specific headers.

**Persistent NVMe archive.** Every log line, goal state, packet, completed subagent call, cache snapshot, agent state change and board change is appended synchronously (queued) as JSONL to `archive/events.jsonl` and replayed into a 6,000-entry in-memory tail on boot. The PCIE-1 card and archive page show total persisted entries, byte size, type counts, runs, search and expandable payloads. Per-chip model routing and per-worker model choices persist to `workspace/agent-models.json` and `workspace/subagent-models.json`.

**Self-extension, auto-applied with rollback.** Agents may only write under `workspace/peripherals/` (path is constructed server-side; the model only supplies name, role and brief). Every write is preceded by a snapshot of `workspace/`. A registry failure is counted; three consecutive manifest failures trip the watchdog, which restores the latest snapshot and re-enumerates. Any snapshot can also be reverted by hand from **BOARD STATE**.

## Limits & notes

- **REST:** `GET /api/state`, `POST /api/goal`, `POST /api/ask`, `POST /api/extend`, `POST /api/revert`, `POST /api/reset`, `GET /api/archive?limit&offset&type&q&from&to`, `POST /api/agent-model`, `POST /api/subagent-model`.
- Kado's daily counters reset at UTC midnight; restarting the server resets them too (in memory). The archive in `archive/` is the durable record of everything else; `runs/*.jsonl` remains a per-session broadcast log.
- `runs/`, `archive/`, `workspace/.snapshots/`, `workspace/agent-models.json` and `workspace/subagent-models.json` are gitignored. `.env` is gitignored and never committed.
- The gateway keys never reach the browser: the UI only talks to the local server's `/api` and `/ws`. Free-subagent prompts are redacted of key-like strings and carry no blackboard/secrets by default.
- OpenAI secondary routing is wired but dormant until `OPENAI_API_KEY` + `OPENAI_MODEL` are set. OpenAI's API is not included with a ChatGPT login/subscription.
- Experimental providers that require a paid verification, leaked keys, or account signup automation are intentionally not integrated.
- Live calls are non-streaming; the packet animation is driven by the bus, not by token streaming.

## Roadmap ideas

- Replay a recorded session from `archive/events.jsonl` on the board with a scrubber.
- Let the GPU agent emit layout hints that actually rearrange chips.
- Streaming token output inside the chip dossiers.
