# CadoBoard

**A local visual motherboard where every chip is an AI agent, and every message between them is a visible packet on a copper trace.**

![Node 22+](https://img.shields.io/badge/node-22%2B-5FA04E?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![React + Vite](https://img.shields.io/badge/UI-React%20%2B%20Vite-61DAFB?logo=react&logoColor=black)
![Local first](https://img.shields.io/badge/local--first-history%20stays%20on%20this%20PC-5EF2C0)

You give the board a goal or ask it a question in **Board Chat**. The **BIOS** decomposes it into a task graph and concrete success criteria. **CPU0** runs a bounded **thinking loop** — research, plan, dispatch, strict critic, refine and retry — until the critic passes the work or the attempt budget runs out. **RAM** keeps the blackboard. **GPU**, **NIC**, **CHIPSET**, **PSU** and **CLOCK** each do one narrow job with only a slice of context. **PSU** rations the Kado inference budget. The **SUB** hub dispatches small off-budget tasks to a pool of keyless free models. When the board needs a capability it doesn't have, the **NIC** fabricates a new peripheral, hot-plugs it into the free PCIe lane, and the board literally grows a new chip — with one-click rollback if it misbehaves. **Board Chat** has a persisted **thinking-mode** toggle and scopes conversations to project folders or general chats. Real **worker PCs on your LAN** and six **simulated PCs** wired to the main board as the **main server** appear in a zoomable **PC network stage** and **PC rack**: click any PC to see its motherboard, each component's model and whether it has access.

Everything meaningful the board does is appended to the **NVMe archive** on **PCIE-1** (`archive/events.jsonl`), which survives restarts and has its own browsable page. Board Chat conversations are remembered locally too, in `archive/chats.jsonl`.

Built for **Kado** (`https://api.kado.so/v1`, model `kado`, which serves `Kado Standard · DeepSeek-V4.1-Flash-1017`).

---

## Quick start

**Requirements:** Node.js 20+ (22 LTS recommended) and npm.

```bash
git clone <your-repo-url> cadoboard
cd cadoboard
npm install
cp .env.example .env        # then paste your key into KADO_API_KEY
npm run dev                 # server :8787 + UI :5173
```

Open **http://localhost:5173**.

Single-port / production mode:

```bash
npm run build
npm start                   # serves the built UI on http://127.0.0.1:8787
```

**No key? It still runs.** Without `KADO_API_KEY` the board boots in *dry mode*: every agent call — including the free pool and Board Chat — is answered locally by a believable stand-in, so the whole pipeline, animations, chat history, archive and rollback are fully demoable with no network.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Run the Fastify server (`:8787`) and Vite dev server (`:5173`) together. |
| `npm run dev:server` / `npm run dev:web` | Run just one side. |
| `npm run build` | Build the production UI into `web/dist`. |
| `npm start` | Serve API + WebSocket + built UI from `http://127.0.0.1:8787`. |
| `npm run worker -- http://<main-pc-ip>:8787 "Studio PC"` | Run a real worker PC on the LAN (own `.env`, own free pool or key). |
| `npm run typecheck` | Strict TypeScript check for server and web. |

---

## What's on the board

### Board Chat — one prompt, the whole board answers

Click **CHAT** in the top bar (the badge counts saved conversations) to open the Board Chat popup.

- **Chat-style layout** — project folders and conversation history on the left, the active thread on the right, composer pinned at the bottom. `Enter` sends, `Shift+Enter` adds a new line.
- **Project-scoped or general chats** — the left sidebar lists **project folders**; click one to open only that folder's conversations (`PROJECT CHATS`). **NEW CHAT IN THIS PROJECT** keeps the build target, and the bottom bar's **general chat** button switches back to a general chat with no folder access. Chats with no folder live only in the bottom-left **GENERAL CHATS** list, never mixed into project lists.
- **Honest outcomes** — a reply is marked **verified** (`done`) only when the strict critic passes with real evidence; otherwise the bubble is **unverified**, **blocked** or **failed**, and it states what is still missing, why the loop stopped, and what commands actually ran. An exhausted budget never claims "done".
- **TEST BENCH** — in a project-folder run the chips can call a `run` tool to execute real commands inside that folder through an argv-only allowlist (no shell): `node <file>`, `node --check`, `npm install`, `npm run <script>`, `npm test`, `npx --no-install`, `python <file>`, and read-only/known `git` subcommands. Output, exit code, time and timeout are recorded as evidence (`think.runs`, blackboard, critic, reply), every command is written to `workspace/audit.jsonl`, and env vars are scrubbed (no `.env`/provider keys).
- **Capability requests** — when a chip needs something it does not have (exec/install/network/env or an ambiguous decision), it pauses and asks: a **NEEDS YOUR PERMISSION** card in Board Chat lets you **ALLOW ONCE**, **ALLOW FOR PROJECT** or **DENY**, with an optional answer. Unanswered requests expire instead of looping. Grants live in `workspace/permissions.json` (gitignored) and are editable per scope in the **SYSTEM → SELF** panel.
- **REFINE PROMPT** — rewrites the composer draft into a testable brief (goal, deliverable, acceptance tests, non-goals) without running the board; flags disallowed requests such as leaked API keys. `POST /api/brief`.
- **Thinking mode toggle** — the composer foot toggle is ON by default: the board researches, plans, acts, verifies, critiques, refines and retries until the critic's criteria pass, and every step is kept as a visible trace on the reply. Switch to OFF (quick) for one pass with no research/retry loop. The choice is remembered per conversation via `POST /api/chat-mode`.
- **Live progress + live trace** — while the board works, a pending bubble shows the current phase, thinking attempt, critic score, active chips and elapsed seconds, and the **LIVE THINKING TRACE** panel streams each research/plan/act/critique/refine/retry step under it. After the reply, the trace is collapsed into a **THINKING TRACE** (or **QUICK RUN TRACE**) panel that expands from local history.
- **Follow-ups remember context** — each new message hands the recent conversation (up to 10 messages / 5,000 characters) to BIOS and pins it on the blackboard as `chat:history`, so "multiply that by 3" refers to the answer before it.
- **Remembered locally** — conversations (including their `thinking` mode, folder scope and message `think` traces) are appended to `archive/chats.jsonl` (survives restarts, replayed on boot). Each message is also recorded in the NVMe archive as a `chat` entry.
- **Structured replies** — verified/unverified/blocked/failed pill, thinking/quick tag, attempt count, tokens, elapsed time, model label, `copy`, and `open run ↗` to jump to the archive.
- **No double popup** — chat runs do not trigger the standalone goal-complete popup; the answer already lands in the thread. A new chat or follow-up waits while the board is busy with another run.
- **Keyboard-friendly** — `Esc` closes the popup, the composer keeps focus, and a new chat offers starter suggestions.
- **API** — `POST /api/chat` accepts `message`, optional `conversationId`, optional `folder` (`""` clears it), and optional `thinking` (`false` = quick mode). `GET /api/chats` returns saved conversations and any active run; `GET /api/chats?folder=` filters to a project folder and `?folder=` (empty) to general chats only. `POST /api/chat-mode` with `{ conversationId, thinking }` persists a conversation's toggle.

#### Build in a local folder

1. In **CHAT → PROJECT FOLDERS**, enter a full path such as `C:\Users\you\Projects\my-game` and click **USE**. CadoBoard creates the folder if needed and opens its project chats.
2. Send a prompt such as “Build a playable tic-tac-toe game in a single HTML file.” The chips can list, read, and write project files in that folder. The reply lists the files actually written and can tell you how to open them.
3. Keep chatting to revise the same project, switch to another recent folder, start **NEW CHAT IN THIS PROJECT**, or choose **general chat** in the bottom bar to send prompts without project access. Only project chats appear under their folder; general chats stay in the bottom-left list.

Recent folders are saved in `workspace/folders.json`; the conversation remembers the target used on its last prompt. **Live builds can overwrite project files**, and the TEST BENCH can run `npm install` (lifecycle scripts enabled by default via `BENCH_INSTALL_SCRIPTS=1`; set `0` or toggle `scripts` in a grant to pass `--ignore-scripts`) and project commands inside the selected folder. Network is allowed inside a granted folder; `net:false` commands get a dead proxy, which stops well-behaved clients but is not an OS-level sandbox. Prompts and project text the chips read may be sent to the configured model providers. Package installation and every command are audit-logged. Dry mode produces local starter templates and skips files that already exist; the bench can still be exercised directly on loopback via `POST /api/bench/run`.

`POST /api/folder` with `{"path":"…"}` selects and remembers a folder. `GET /api/folders` lists recent folders, and `DELETE /api/folder` with `{"path":"…"}` forgets one without changing its files.

### Self-improvement (`SYSTEM → SELF`)

- **Audit** — a cheap read-only scan of the repo (git branch/commit/dirty state, `web/dist` freshness, file count, `TODO`/`FIXME` markers) writes findings into the backlog (`workspace/backlog.json`). Never reads `.env` or secrets.
- **Backlog** — findings and operator-added items (kind, priority) appear in **SYSTEM → SELF**; run an item, remove it, or queue one by hand.
- **Worktree runs** — each run starts an isolated git worktree under `workspace/self/` on a new branch `cado/self-…` and gives the board a self-improvement goal (read, edit, verify with `npm run typecheck` and `npm run build`). The live checkout is never edited by the run.
- **Review then apply** — a verified run parks the branch with its report, diff stat and worktree for review. **APPLY** merges the branch into the live checkout only when the working tree is clean; **DISCARD** removes the worktree and branch. Nothing merges automatically (`SELF_APPLY=1` is reserved and still waits for review).
- **Idle autonomy** — when the board has been idle for `SELF_IDLE_MINUTES` and caps allow, the daemon audits if needed and starts the next open item, bounded by `SELF_MAX_RUNS_DAY` and `SELF_MAX_TOKENS_DAY`. Live model only; dry mode refuses. Disable with `SELF_ENABLED=0` or disable auto-runs with `SELF_AUTO=0`.

### Goal bar and mission control

- **Goal bar** — type a goal in the top bar and hit `RUN`. BIOS turns it into 2–4 tasks plus testable success criteria; CPU0 thinks in bounded attempts (*research → plan → dispatch → critic → refine/retry*) until the strict critic passes the work or `THINK_MAX_ATTEMPTS` is reached. The Inspector and goal popup show the full thinking trace, critic score and attempt count. When a standalone goal finishes, a result popup opens with the answer and a shortcut to the archived run.
- **Thinking mode** — each attempt picks the next units, dispatches them, then CPU0 acts as a strict critic: it scores the evidence 0–100 against the goal and criteria (`THINK_PASS_SCORE`, default 80) and lists concrete gaps. Below the bar, those gaps are folded into refined briefs (plus a critic-proposed retry unit) for the next attempt. Goals that need current/public facts get one bounded NIC web-research step (at most `THINK_RESEARCH_CALLS`, default 2 per run; disable with `THINK_RESEARCH=0`). Attempts are capped by `THINK_MAX_ATTEMPTS` (default 4, max 8) and the PSU budget; if the budget runs out the board stops honestly with the partial result.
- **Click any chip** — opens its **dossier popup** and syncs the side **INSPECTOR**: role, live state, current task, last result, tokens, requests, faults, pins on RAM, recent bus traffic, model routing and an `ASK` box.
- **SYSTEM tab** — the side panel has two tabs, `INSPECTOR` and `SYSTEM`; SYSTEM holds a `LOG` / `BOARD` segmented toggle. **LOG** is the live console of every bus event, agent report, task graph and fault (blue lines are bus broadcasts). **BOARD** shows NVMe archive shortcut, free PCIe lanes, fabricated peripherals, workspace snapshot list with per-snapshot `REVERT`, and the RAM cache.
- **CACHE (RAM)** — the blackboard is the board's cache of recent data. Selecting **RAM** shows what every chip has pinned, with author and timestamp.
- **ASK \<chip\>** — ask any chip directly from its dossier or the inspector. The request enters through the NIC, the chip lights up, runs its own tool loop with the same budget and blackboard, and streams packets while it works. Answered chips can ask peers in turn. `POST /api/ask` also accepts `{ "agent": "sub:scout", "question": "…" }` to run one free worker directly.
- **Model routing** — every chip's dossier, the inspector, the Power popup and a main-PC motherboard slot carry a model picker: `Kado` (default), `OpenAI` (only when configured), or any free-pool model (`free:<model>`). Out of the box, the main board routes **RAM, GPU, PSU, CHIPSET and CLOCK** to distinct keyless free-pool models while **BIOS, CPU0, NIC and VALIDATOR** stay on Kado; the **SUB** hub keeps its own 11-model free pool. Overrides persist to `workspace/agent-models.json` and apply from that chip's next call; free-pool models never consume Kado's daily budget. Worker model choices persist to `workspace/subagent-models.json`.
- **Topbar overflow menu** — the topbar keeps only the essentials: brand, goal input, `RUN`, `CHAT`, `PCS`, `⋯` (GROW BOARD, FREE ACCESS OFFERS, NVMe ARCHIVE, RESET BOARD) and the PSU meter/power popup. **RESET** clears the blackboard and active goal; chat history is kept.

### SUB hub — keyless free subagents

Click the **SUB** chip to open the **Subagent Bay**: ten keyless free workers, their states, last results, live counters, per-worker model picker and per-worker ask boxes. Each call leaves `caller → SUB → caller` packets on the board. Agents can also hand small tasks to workers mid-run with the `delegate` tool (RAM, GPU, CHIPSET, NIC, PSU and CLOCK), and the operator can run one directly with `sub:<worker>`.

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

The pool uses anonymous access to **Kilo AI Gateway** (`https://ai-gateway.kilo.ai/api/v1`) — 11 free model ids in the roster, no key or signup. The public endpoint allows roughly 200 requests/hour/IP; the board caps itself at 150/hour and 3 in flight, ignores `response_format`, and retries once on `kilo-auto/free` if a specific model errors. Free models may log or train on prompts: the board only sends a worker's own system prompt plus the small task, strips key-like strings with `redactSecrets`, and shows a warning in the UI. Don't paste secrets into a free worker. Set `FREE_ENABLED=0` to disable the pool.

### PC network stage, simulated PCs & real LAN workers

The stage shows the main board as the **main server** wired to six **simulated PCs** — **Builder Node**, **Research Node**, **Archive Node**, **Render Node**, **Test Bench** and **Edge Node** — in a zoomable, panable network view. They live inside the simulation and have their own motherboard popups with keyless free-pool components (models cycled from the free pool); they are not real LAN machines or LAN workers. Use the mouse wheel or zoom buttons to zoom, drag the background to pan, click the minimap to jump, **FIT NETWORK** to frame all PCs, or **MAIN SERVER** to recenter the board. If the free pool is disabled (`FREE_ENABLED=0`), simulated PCs show missing access.

CadoBoard can also spread work across **real machines on your LAN** — worker PCs are optional and use their own `.env` and keys:

1. On the main PC, set `HOST=0.0.0.0` in `.env`, allow the port through your firewall, and restart.
2. Both PCs share the same `WORKER_TOKEN`: leave it unset on the main PC to auto-generate `workspace/worker-token`, copy that file to the worker PC (same repo layout), or set the same `WORKER_TOKEN` in both `.env` files. The token is never sent to a browser or pasted into chat.
3. On the worker PC (same checkout with its own `.env`: keyless free pool enabled by default, or its own `KADO_API_KEY` / OpenAI-compatible key), run:

   ```bash
   npm run worker -- http://<main-pc-ip>:8787 "Studio PC"
   ```

   (`npx tsx server/src/worker.ts --main http://<main-pc-ip>:8787 --name "Studio PC"` also works.)

The worker registers its own components, heartbeats, long-polls for units, runs each unit with **its own** local free pool or key, and posts back only the result text and token count. The main PC never sends its keys over the LAN. When a powered worker is online, non-folder units are dispatched to it; if it fails or times out (`WORKER_TASK_MS`), the main PC falls back to local dispatch. Folder builds stay on the main PC.

- **PC rack** — the topbar `PCS` button shows the count; a slim rack under the board lists every PC (main server, six simulated PCs and LAN workers) with role/status LED and ready-component count. Click a card (or `PCS`) to open its **motherboard popup**.
- **Motherboard popup** — shows each motherboard slot (`CPU`, `RAM`, `NIC`, `GPU`, `SUB HUB`, `PSU`) with the model it runs and whether it has `ACCESS ✓` or `NO ACCESS`. A PC is **powered/on only when every component has access**. The main PC's routable slots have their model picker inline (route to `Kado`, `OpenAI` when configured, or a keyless free model) and apply from the next call; simulated PCs show mirrored free-pool components, and a worker's slots are reported by that machine and are changed only in its own `.env`.
- **Worker details** — host, platform, current task, tasks run, tokens, faults, last seen, and LAN connection steps. Workers that stop heartbeating (past `WORKER_OFFLINE_MS`) show offline.

### Free access offers

Open **⋯ → FREE ACCESS OFFERS** to see legitimate ways to give PC components model access:

- A curated catalog of public free tiers: the keyless **Kilo AI Gateway** pool (no signup), **Kado** (the board's primary rail), and OpenAI-compatible free tiers (OpenRouter, Groq, Gemini, Mistral, Cerebras, GitHub Models, Cloudflare Workers AI) that the dormant OpenAI rail can use via `OPENAI_BASE_URL` + `OPENAI_API_KEY` + `OPENAI_MODEL`.
- Each offer card shows whether it is already configured on this PC, its limits/notes, the `.env` variable names to set (never values), and links to the provider's official page / signup page so **you** sign up yourself.
- **SCAN PUBLIC FREE TIERS** asks the NIC to run one bounded live web lookup of official provider pages (needs a Kado key; refused in dry mode) and merges any new free tiers into `workspace/offers.json`.
- CadoBoard **never** collects, stores, reuses, resells or automates signups for credentials, and never handles leaked or shared keys. Keys stay in `.env` on the PC that uses them.

### PCIE-1 NVMe archive

Click the **PCIE-1 storage card** on the board (or the topbar `NVMe` button) to open the **Cado Archive** page at `#/pcie-1`:

- Persisted entry count, disk size, last write, in-memory tail, and counts by type.
- Filter chips by type: `RUNS`, `LOGS`, `PACKETS`, `SUBAGENTS`, `CHATS`, `CACHE`, `AGENTS`, `BOARD`.
- Full-text search across archived payloads.
- Goal runs sidebar — click a run to isolate every log, packet, subagent call and chat message recorded between its start and finish.
- Newest-first entries with expandable JSON, paging, and manual refresh.

Every log line, goal state, packet, completed subagent call, chat message, cache snapshot, agent state change and board change is appended as JSONL to `archive/events.jsonl` and replayed into a 6,000-entry in-memory tail on boot.

- **PSU meter / Power popup** — click the PSU meter in the top bar to open **Power & Routing**: Kado PSU gauges, free-pool gauges, OpenAI status, `RailLinks` cards showing exactly which motherboard components are linked to the Kado rail, the free pool/SUB hub, or OpenAI, archive sink info, and a per-chip model routing table. OpenAI's rail shows dormant/empty until configured.
- **GROW BOARD** — in the `⋯` menu: dispatches the NIC to fabricate one new peripheral with a forced `write_peripheral` tool call. It snapshots the workspace, writes `workspace/peripherals/<id>.json`, re-enumerates the bus, and the chip appears in the free lane (PCIE-2). Roll one back to grow again.

### Live web lookup

The NIC is marked `"web": true` in [`agents/nic.json`](agents/nic.json), which switches Kado's built-in web search on for its turns (`x-kado-web-search: on`). It can research current facts and public pages. It cannot log in to private sites like Facebook, and its prompt tells it to say so rather than fake results.

### Agents asking each other

RAM, GPU, CHIPSET, PSU, CLOCK and NIC can call `ask_agent` mid-task: a visible `REQUEST` packet goes out, the peer lights up and answers, and a `RESPONSE` packet comes back. Peer questions cannot recurse further than one hop. The same chips can call `delegate` to hand a small self-contained task to a free subagent worker.

---

## The roster

| Chip | Role | Tools |
|---|---|---|
| **BIOS** | Turns the operator goal into a task graph (JSON). | — |
| **CPU0** | Plans each attempt (≤2 units), then acts as strict critic scoring evidence and refining retries (JSON). | `note` |
| **RAM** | Working memory / cache: pins the facts that must survive an attempt. | `note`, `read_blackboard`, `ask_agent`, `delegate` |
| **GPU** | Visual cortex: turns state into structure a human can see. | `note`, `ask_agent`, `delegate` |
| **CHIPSET** | Bus router: ordering, retries, fault isolation. | `broadcast`, `note`, `ask_agent`, `delegate` |
| **NIC** | External interfaces, live web lookup, peripheral fabrication. | `write_peripheral`, `note`, `broadcast`, `read_blackboard`, `ask_agent`, `delegate` |
| **PSU** | Budget reasoning (and the real governor below). | `note`, `ask_agent`, `delegate` |
| **CLOCK** | Ordering, timing, cycle boundaries. | `note`, `ask_agent`, `delegate` |
| **SUB** | Synthetic hub in front of the keyless free worker pool. | dispatches subagent workers |

Agent prompts live in [`agents/`](agents) as plain JSON — edit a prompt, restart, done. Fabricated peripherals are written to `workspace/peripherals/` in the same format and loaded by the same registry. Free worker manifests live in [`subagents/`](subagents).

---

## How it works

### Request flow

```
Board Chat prompt / Goal bar
          │
          ▼
   NIC ──REQUEST──▶ CPU0 ──▶ BIOS        decompose into 2–4 named tasks + criteria
                                  │          (Board Chat also passes chat:history)
                                  ▼
                  ┌── thinking attempt (up to THINK_MAX_ATTEMPTS) ──┐
                  │  [NIC research, when needed]                    │
                  │  CPU0 plan ──▶ ≤2 units                         │
                  │  chips on the bus (or a LAN worker PC)          │
                  │  RAM blackboard pins results                    │
                  │  CPU0 critic: score 0-100, pass/fail, gaps,     │
                  │  next refined units                             │
                  └── fail below THINK_PASS_SCORE? refine & retry ──┘
                                  │ pass
                                  ▼
                          goal.result + thinking trace
```

**One brain, many hands.** Kado's managed free tier publishes 60 RPM, 5 concurrent, 1,000 requests and 2M effective tokens per UTC day. The PSU governor keeps a safety margin: **55 RPM, 5 concurrent, 1,000 requests/day and 1,950,000 tokens/day**, and surfaces the rail state in the header. Each attempt costs up to one BIOS call, one optional research call, one CPU plan call, at most two narrow unit calls, one CPU critic call and one possible retry-brief call. When the rail sags, the board waits instead of dying. Free-pool worker calls, units run on LAN worker PCs and OpenAI-routed chips run on their own separate meters and never touch the Kado PSU.

**Strict JSON where it matters.** BIOS, plan and critic calls ask for `response_format: json_object` on Kado/OpenAI (the free pool ignores that field and replies are still parsed tolerantly). `x-kado-web-search: off` keeps worker turns deterministic on Kado; only Kado receives Kado-specific headers. Research calls explicitly use Kado's web lookup and only touch public pages.

**Self-extension, auto-applied with rollback.** Agents may only write under `workspace/peripherals/` (the path is constructed server-side; the model only supplies name, role and brief). Every write is preceded by a snapshot of `workspace/`. A registry failure is counted; three consecutive manifest failures trip the watchdog, which restores the latest snapshot and re-enumerates. Any snapshot can also be reverted by hand from **BOARD STATE**.

### Repository layout

```
cadoboard/
├─ agents/                 chip manifests (bios, cpu, ram, gpu, chipset, nic, psu, clock)
├─ subagents/              10 keyless free worker manifests
├─ shared/
│  └─ types.ts             wire types shared by server and web
├─ server/src/
│  ├─ index.ts             Fastify + WebSocket, REST routes, static UI, SPA fallback
│  ├─ orchestrator.ts      simulation: goal loop, chat, subagent hub, routing, extension, archive
│  ├─ chatstore.ts         append-only local chat history (archive/chats.jsonl)
│  ├─ archive.ts           NVMe ArchiveStore: archive/events.jsonl + tail query
│  ├─ freepool.ts          keyless Kilo free-model calls, hourly/concurrency caps, redaction
│  ├─ runtime.ts           runTask(): narrow context + tool loop for one chip
│  ├─ llm.ts               provider-aware OpenAI-compatible client + dry-mode stand-in
│  ├─ workers.ts           LAN worker hub: registration, heartbeat, queue, long-poll claim/result
│  ├─ worker.ts            worker PC CLI (`npm run worker -- <main-url> "<name>"`)
│  ├─ offers.ts            curated free-tier catalog + bounded public-web research (no keys)
│  ├─ governor.ts          metered rail: sliding-window RPM, concurrency, daily budgets
│  ├─ bus.ts               packets with latency; every packet is emitted and archived
│  ├─ blackboard.ts        RAM: shared key/value store + bounded digest for context slices
│  ├─ registry.ts          loads agents/, subagents/ and workspace/peripherals/
│  ├─ workspace.ts         allowlisted writes, content snapshots, revert
│  ├─ tools.ts             tool definitions + executor (incl. ask_agent, delegate)
│  └─ runlog.ts            every broadcast event appended to runs/<session>.jsonl
├─ web/src/
│  ├─ App.tsx              shell, hash routing, popups, topbar, chat state
│  ├─ board/               SVG motherboard, layout geometry, zoomable network stage, packet canvas
│  ├─ components/          ChatModal, PcRack, PcModal, OffersModal, ThinkTrace, SubagentBay, Modal, ModelSelect, PsuMeter, CacheList
│  ├─ panels/              Inspector, DetailModals, ArchivePage, Console, BoardPanel
│  ├─ lib/useBoard.ts      WebSocket client + event reducer
│  └─ styles.css           the whole look
├─ .env.example            every supported variable, documented
└─ README.md
```

### Local data

Runtime data stays on this PC and is gitignored:

| Path | Purpose |
|---|---|
| `.env` | Keys and local settings. Read by the server only. |
| `archive/events.jsonl` | Append-only NVMe archive of the simulation. |
| `archive/chats.jsonl` | Append-only Board Chat snapshots; replayed on boot. |
| `workspace/agent-models.json` | Persisted per-chip model routing overrides. |
| `workspace/subagent-models.json` | Persisted per-worker model choices. |
| `workspace/folders.json` | Recent local build folders. |
| `workspace/offers.json` | Public free-tier offers found by research (no secrets). |
| `workspace/permissions.json` | Per-scope autonomy grants (exec/install/network/scripts). |
| `workspace/audit.jsonl` | Append-only record of every TEST BENCH command and self-apply merge. |
| `workspace/backlog.json` | Self-improvement backlog and review reports. |
| `workspace/self/` | Isolated git worktrees for self-improvement runs. |
| `workspace/worker-token` | Auto-generated shared LAN worker token (never sent to browsers). |
| `workspace/peripherals/`, `workspace/protocols/` | Agent-fabricated peripherals / workspace files. |
| `workspace/.snapshots/` | Rollback snapshots (up to 30). |
| `runs/*.jsonl` | Per-process broadcast log. |

---

## Configuration

Copy `.env.example` → `.env`.

| Variable | Default | Notes |
|---|---|---|
| `KADO_API_KEY` | — | Required for live Kado turns. Read by the local server only; never sent to the browser. |
| `KADO_BASE_URL` | `https://api.kado.so/v1` | Primary gateway. |
| `KADO_MODEL` | `kado` | `kado` resolves to `Kado Standard · DeepSeek-V4.1-Flash-1017`. |
| `INSTALL_ID` | `cadoboard-local` | Opaque per-user `safety_identifier` Kado asks for. No PII. |
| `PORT` | `8787` | Server port. |
| `HOST` | `127.0.0.1` | Bind address. Set `0.0.0.0` to accept real LAN worker PCs (allow the port in your firewall). |
| `WORKER_TOKEN` | generated in `workspace/worker-token` | Shared secret LAN workers authenticate with (`x-worker-token`). Never sent to the browser; set the same value on worker PCs or copy the token file. |
| `DRY_MODE` | `0` | `1` forces local stand-ins for every provider (also implied when no Kado key is set). |
| `THINK_MAX_ATTEMPTS` | `4` | Thinking-loop attempt cap per goal (`1`–`8`). |
| `THINK_PASS_SCORE` | `80` | Critic score (40–100) required to accept the work. |
| `THINK_RESEARCH` | `1` | Allow a live public-web research step when the goal needs current facts (`0` off). |
| `THINK_RESEARCH_CALLS` | `2` | Hard cap on research calls per run. |
| `RUN_TOKEN_BUDGET` | `60000` | Per-run token cap; exceeded runs stop honestly as unverified/unfinished. |
| `RUN_MAX_MS` | `600000` | Per-run wall-clock cap. |
| `RUN_STALL_DELTA` | `5` | Stop when two attempts gain fewer critic points than this. |
| `AUTONOMY` | `self` | `ask` (never auto), `project`, `self` (exec/install/network auto inside a granted project folder; outside asks), `idle` (self plus idle self-work). |
| `BENCH_ENABLED` | `1` | Enable the TEST BENCH `run` tool. |
| `BENCH_TIMEOUT_MS` / `BENCH_MAX_OUTPUT` | `60000` / `8000` | Per-command timeout and output cap. |
| `BENCH_MAX_COMMANDS` | `12` | Commands a single run may execute before it must report. |
| `BENCH_INSTALL` / `BENCH_NETWORK` / `BENCH_INSTALL_SCRIPTS` | `1` / `1` / `1` | Allow installs, network, and npm lifecycle scripts (`0` = `--ignore-scripts`). |
| `SELF_ENABLED` / `SELF_AUTO` | `1` / `1` | Self-improvement and idle auto-runs. |
| `SELF_IDLE_MINUTES` | `15` | Idle time before an auto self-run starts. |
| `SELF_MAX_RUNS_DAY` / `SELF_MAX_TOKENS_DAY` | `3` / `200000` | Daily caps on self-improvement runs and tokens. |
| `SELF_APPLY` | `0` | Reserved; changes still wait for operator APPLY. |
| `WORKER_CLAIM_MS` | `20000` | Worker long-poll timeout in ms. |
| `WORKER_TASK_MS` | `90000` | How long the main waits per worker unit before falling back to local dispatch. |
| `WORKER_OFFLINE_MS` | `45000` | Heartbeat silence before a worker is shown offline. |
| `FREE_ENABLED` | `1` | Keyless free subagent pool via Kilo AI Gateway. `0` turns it off. |
| `FREE_BASE_URL` | `https://ai-gateway.kilo.ai/api/v1` | Anonymous free-model endpoint. |
| `FREE_LIMIT_HOUR` / `FREE_ACTIVE` | `150` / `3` | App-side hourly request cap and concurrency cap. |
| `FREE_MAX_TOKENS` / `FREE_TIMEOUT_MS` | `520` / `45000` | Per-call token cap and timeout. |
| `FREE_EXTRA_MODELS` | — | Comma-separated extra free model ids to add to the roster. |
| `KILO_API_KEY` | — | Optional, only for your own Kilo account. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | — | Optional secondary provider. Dormant until both are set. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible endpoint. |
| `OPENAI_CHIPS` | — | Comma-separated chip ids routed to OpenAI by default. |
| `OPENAI_RPM`, `OPENAI_ACTIVE`, `OPENAI_DAILY_REQUESTS`, `OPENAI_DAILY_TOKENS` | `30`, `3`, `500`, `2,000,000` | OpenAI's own meter, separate from Kado's PSU. |

---

## API

All routes are served by the local Fastify server. Errors return `{ ok: false, reason }`.

| Method & path | Body / query | Purpose |
|---|---|---|
| `GET /api/state` | — | Full snapshot: agents, PSU, free pool, archive, assignments, chats (with `thinking`/`think`), board, goal (with `think` trace), cache, logs, `pcs` (main + simulated + LAN workers), `offers`. |
| `GET /api/pcs` | — | `{ pcs }` — the main PC, six simulated PCs and registered LAN worker PCs with component access and `simulated` flag. |
| `GET /api/offers` | — | Free-tier offer catalog + research status (`configured` flags only; never keys). |
| `POST /api/offers/research` | — | Ask the NIC for one bounded public-web scan of official free tiers (409 in dry mode). |
| `GET /api/chats` | `folder?` | `{ chats, active }` — saved conversations (newest first) and any running chat. Omit `folder` for all; `folder=…` returns only that project; empty `folder=` returns general chats only. |
| `POST /api/chat` | `{ conversationId?, message, folder?, thinking? }` | Run one prompt through the whole board. Returns `{ ok, conversation, message }`; `conversationId` omitted starts a new conversation; `folder` (`""` clears) and `thinking` (`false` = quick) set the target/loop mode. |
| `POST /api/chat-mode` | `{ conversationId, thinking }` | Persist a conversation's thinking/quick toggle. |
| `POST /api/brief` | `{ text, folder? }` | Refine a draft prompt into a testable brief (no run). |
| `POST /api/capability` | `{ id, decision: allow\|deny, scope?: once\|project, answer? }` | Answer a pending capability request and resume the paused run. |
| `GET /api/permissions` | — | `{ permissions }` — saved per-scope grants. |
| `POST /api/permissions` | `{ scope, exec?, install?, network?, scripts? }` | Update a grant for `global` or `project:<path>`. |
| `GET /api/audit` | — | `{ audit }` — recent bench/self-apply command records. |
| `POST /api/bench/run` | `{ cmd, args?, folder, cwd?, timeoutMs?, net? }` | Loopback-only direct TEST BENCH call; refusals return `ok: false` with a `blocked` reason. |
| `GET /api/self` | — | Self-improvement state, health, backlog. |
| `POST /api/self/audit` | — | Run the repo audit and merge findings. |
| `POST /api/self/backlog` / `DELETE /api/self/backlog` | `{ title, detail?, kind?, priority? }` / `{ id }` | Add or remove a backlog item. |
| `POST /api/self/run` | `{ id? }` | Start a self-improvement run in a fresh worktree. |
| `POST /api/self/apply` / `POST /api/self/discard` | `{ id }` | Merge a reviewed branch into the live checkout / discard it. |
| `POST /api/goal` | `{ text }` | Start a standalone board run. |
| `POST /api/ask` | `{ agent, question }` | Ask one chip by id, or `sub:<worker>` for a free worker. |
| `POST /api/extend` | — | Dispatch the NIC to fabricate one peripheral into the free PCIe slot. |
| `POST /api/revert` | `{ snapshotId }` | Roll the workspace back to a snapshot. |
| `POST /api/reset` | — | Clear the blackboard and active goal (chat history is kept). |
| `GET /api/archive` | `limit`, `offset`, `type`, `q`, `from`, `to` | Query the NVMe archive; `from`/`to` are epoch-ms bounds. Types: `log`, `goal`, `packet`, `subagent`, `chat`, `cache`, `agent`, `board`. |
| `POST /api/agent-model` | `{ agent, model }` | Route a chip to `kado`, `openai` (only if configured) or `free:<model>`. |
| `POST /api/subagent-model` | `{ worker, model }` | Assign a free-pool model id to a worker. |
| `POST /api/workers/register` | `{ name, host?, platform?, components }` | Worker registers its components. Component fields are whitelisted — extra fields/keys are dropped. |
| `POST /api/workers/heartbeat` | `{ id }` | Worker heartbeat. |
| `POST /api/workers/claim` | `{ id }` | Long-poll for the next queued unit (`{ task }` or null). |
| `POST /api/workers/result` | `{ id, taskId, ok, text, tokens, ms, error?, model? }` | Return a unit's result to the main PC. |
| `WS /ws` | — | Push channel: `hello` snapshot, then `packet`, `agent`, `log`, `goal`, `busy`, `psu`, `cache`, `board`, `subagent`, `freepool`, `assignments`, `chat`, `archive`, `boot`, `pcs`, `offers`, `capability`, `permissions`, `audit`, `self`. |

---

## Privacy, limits & notes

- **Keys and the worker token never reach the browser.** The UI only talks to the local server's `/api` and `/ws`. `.env` is gitignored and never committed. The main PC sends LAN workers only task text and a chip system prompt — never Kado/OpenAI keys. Workers report only `access: boolean` and labels; any credential-like fields are dropped server-side. Free-subagent prompts are redacted of key-like strings and carry no blackboard/secrets by default.
- **Free-tier offers are public information.** The offers list stores only public provider pages, limits and which rail is configured on this PC (`configured: boolean`) — never an API key value. Research uses one bounded NIC web lookup and refuses in dry mode; the UI opens official signup pages for you to sign up yourself.
- **Autonomy is bounded and audited.** Grants are per scope (`global` or `project:<path>`); the TEST BENCH only runs an argv allowlist inside the project folder with a scrubbed environment (never `.env` keys or provider tokens), caps output/time/commands, and logs every command to `workspace/audit.jsonl`. `net:false` uses a dead HTTP proxy (not a hard OS sandbox). Self-work stays in `workspace/self` worktrees; the live checkout is only changed by your explicit APPLY on a clean tree.
- **Local history stays local.** Board Chat history is written only to `archive/chats.jsonl` on this PC; there is no cloud sync or telemetry. It is gitignored so pushing the repo does not publish your conversations.
- **Free models are public.** Kilo's free roster may log/train on prompts; the UI warns about this. Use Kado for anything private.
- **Kado daily counters reset at UTC midnight** and stay in memory, so restarting the server resets the current meters. `archive/events.jsonl` is the durable record of the simulation; `runs/*.jsonl` is a per-session broadcast log.
- **OpenAI is optional and dormant** until `OPENAI_API_KEY` + `OPENAI_MODEL` are set. OpenAI's API is not included with a ChatGPT login/subscription.
- **Web lookup is limited by Kado.** The NIC can search public pages through Kado; it cannot log in to private accounts or scrape a logged-in Facebook feed, and it is prompted to say so instead of inventing results.
- **Not integrated on purpose:** providers that require paid verification (Experiential Labs returns HTTP 402 payment-verification errors for its free models), leaked/shared keys, or account signup automation.
- **Single bus.** A goal run, chat reply, chip ask or board extension holds the bus until it finishes; concurrent requests get HTTP 409. A standalone goal/board action also holds off chat input until it completes.
- **Not streaming tokens.** Live calls are non-streaming; chat and the board show live progress via WebSocket events (phase, attempt, critic score, active chips, elapsed time) and the answer arrives in one piece.

### Troubleshooting

- **Port already in use** — set `PORT=8788` in `.env` and restart (if using the dev UI on `:5173`, check `web/vite.config.ts` proxy target or run the built UI with `npm run build && npm start`).
- **"board is still booting" / 409 busy** — wait for the POST sequence to finish and for the current run to end; the header shows connection and busy state.
- **Everything answers instantly with canned text** — the board is in dry mode. Set a valid `KADO_API_KEY` in `.env` and set `DRY_MODE=0`, then restart.
- **Free workers unavailable** — check `FREE_ENABLED` is not `0`; if the shared gateway is rate-limiting your IP, wait or add your own `KILO_API_KEY`.
- **Worker PC won't connect** — confirm `HOST=0.0.0.0` on the main PC (restart after changing), allow the port through the main PC's firewall, check the worker's `WORKER_TOKEN` matches the main's token (or copy `workspace/worker-token`), and check the URL passed to `npm run worker` uses the main PC's LAN IP. A worker missing a token exits with an error; a stale one shows offline after `WORKER_OFFLINE_MS`.
- **PC shows OFF — MISSING ACCESS** — every component needs model access. On the main PC route Kado components to a keyless free model in the PC popup, or set the relevant key in `.env` and restart; on a worker enable its free pool (`FREE_ENABLED=1`) or give it its own key. If `FREE_ENABLED=0`, free-routed main components and the simulated PCs show missing access. The main UI reports "dry mode" when `DRY_MODE=1` is forcing stand-ins.
- **Want to start fresh?** — stop the server, remove `archive/events.jsonl` and/or `archive/chats.jsonl` (and `workspace/agent-models.json` / `subagent-models.json` to reset routing), then restart.

---

## Roadmap ideas

- Streaming token output inside Board Chat and the chip dossiers.
- Export / import chat conversations and archive slices.
- Replay a recorded session from `archive/events.jsonl` on the board with a scrubber.
- Let the GPU agent emit layout hints that actually rearrange chips.
- Search conversation history from the Board Chat sidebar.

## Contributing

Issues and pull requests are welcome. Before opening a PR, run:

```bash
npm run typecheck
npm run build
```

Never commit `.env`, `archive/`, `runs/`, or `workspace/` runtime files — they are already in `.gitignore`.

## License

No license has been chosen yet. If you plan to publish this repository for others to reuse, add a `LICENSE` file first.
