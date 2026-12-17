import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  ArchiveEntry,
  ArchiveQuery,
  ArchiveStats,
  ArchiveView,
  ServerEvent,
} from "../../shared/types.ts";

const MEMORY_LIMIT = 6000;
const RELATIVE_PATH = "archive/events.jsonl";

/** Only these event types are persisted to the NVMe archive (ticks/PSU noise stays in runs/). */
function payloadFor(event: ServerEvent): unknown | undefined {
  switch (event.type) {
    case "log":
      return event.entry;
    case "goal":
      return event.goal ?? undefined;
    case "packet":
      return event.packet;
    case "subagent":
      return event.call ?? undefined;
    case "cache":
      return { cache: event.cache.slice(0, 12), total: event.cache.length };
    case "board":
      return event.board;
    case "agent":
      return event.agent;
    case "chat":
      // Only message updates are archived; active-state changes are transient.
      if (!event.message || !event.conversation) return undefined;
      return {
        conversationId: event.conversation.id,
        title: event.conversation.title,
        message: event.message,
      };
    default:
      return undefined;
  }
}

/**
 * NVMe-1: an append-only archive of everything meaningful that happens on the
 * board, persisted to archive/events.jsonl on this PC. The in-memory tail feeds
 * the archive page without re-reading the whole file.
 */
export class ArchiveStore {
  private entries: ArchiveEntry[] = [];
  private seq = 0;
  private total = 0;
  private bytes = 0;
  private byType: Record<string, number> = {};
  private firstAt: number | undefined;
  private lastAt: number | undefined;
  private readonly startedAt = Date.now();
  private ready: Promise<void>;
  private queue: Promise<void> = Promise.resolve();
  readonly filePath: string;

  constructor(dir: string) {
    this.filePath = join(dir, "events.jsonl");
    this.ready = mkdir(dir, { recursive: true }).then(() => undefined);
  }

  async init(): Promise<void> {
    await this.ready;
    if (!existsSync(this.filePath)) return;

    try {
      const info = await stat(this.filePath);
      const raw = await readFile(this.filePath, "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as ArchiveEntry;
          if (typeof entry?.seq !== "number" || typeof entry?.type !== "string") continue;
          this.entries.push(entry);
          this.total += 1;
          this.byType[entry.type] = (this.byType[entry.type] ?? 0) + 1;
          this.seq = Math.max(this.seq, entry.seq);
          if (this.firstAt === undefined) this.firstAt = entry.at;
          this.lastAt = entry.at;
        } catch {
          // A torn line from a hard shutdown is skipped, not fatal.
        }
      }
      if (this.entries.length > MEMORY_LIMIT) {
        this.entries = this.entries.slice(this.entries.length - MEMORY_LIMIT);
      }
      this.bytes = info.size;
    } catch {
      // An unreadable archive starts fresh; the page will show 0 until new events arrive.
    }
  }

  /** Persist a broadcast event. Returns true when the event belongs in the archive. */
  record(event: ServerEvent): boolean {
    const data = payloadFor(event);
    if (data === undefined) return false;

    const at = Date.now();
    const entry: ArchiveEntry = { seq: ++this.seq, at, type: event.type, data };
    this.entries.push(entry);
    if (this.entries.length > MEMORY_LIMIT) {
      this.entries.splice(0, this.entries.length - MEMORY_LIMIT);
    }

    this.total += 1;
    this.byType[event.type] = (this.byType[event.type] ?? 0) + 1;
    if (this.firstAt === undefined) this.firstAt = at;
    this.lastAt = at;

    const line = `${JSON.stringify(entry)}\n`;
    this.bytes += Buffer.byteLength(line, "utf8");
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => appendFile(this.filePath, line, "utf8"))
      .catch(() => undefined);
    return true;
  }

  view(): ArchiveView {
    return { total: this.total, bytes: this.bytes, path: RELATIVE_PATH, lastAt: this.lastAt };
  }

  stats(): ArchiveStats {
    return {
      ...this.view(),
      byType: { ...this.byType },
      firstAt: this.firstAt,
      startedAt: this.startedAt,
    };
  }

  query(opts: { limit?: number; offset?: number; type?: string; q?: string; from?: number; to?: number } = {}): ArchiveQuery {
    const limit = Math.max(1, Math.min(1000, Math.round(Number(opts.limit) || 400)));
    const offset = Math.max(0, Math.round(Number(opts.offset) || 0));
    const type = (opts.type ?? "").trim().toLowerCase();
    const q = (opts.q ?? "").trim().toLowerCase();
    const from = Number.isFinite(opts.from) ? Number(opts.from) : undefined;
    const to = Number.isFinite(opts.to) ? Number(opts.to) : undefined;
    const out: ArchiveEntry[] = [];
    let matched = 0;

    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const entry = this.entries[index];
      if (type && type !== "all" && entry.type !== type) continue;
      if (from !== undefined && entry.at < from) continue;
      if (to !== undefined && entry.at > to) continue;
      if (q && !JSON.stringify(entry.data).toLowerCase().includes(q)) continue;
      if (matched >= offset && out.length < limit) out.push(entry);
      matched += 1;
    }

    return { stats: this.stats(), entries: out, matched, from, to };
  }

  /** Wait for all queued appends (used at shutdown). */
  async flush(): Promise<void> {
    await this.queue;
  }
}
