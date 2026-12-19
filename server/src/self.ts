import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { BacklogItem, BacklogKind, SelfHealth } from "../../shared/types.ts";
import { config, configExtra } from "./config.ts";
import { runCommand } from "./bench.ts";
import { uid } from "./util.ts";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "archive",
  "runs",
  "workspace",
  ".snapshots",
  "coverage",
  ".vite",
]);
const TEXT_EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".css",
  ".html",
  ".yml",
  ".yaml",
  ".toml",
]);
const MAX_SCAN_FILES = 400;
const MAX_SCAN_BYTES = 200_000;

export interface AuditResult {
  health: SelfHealth;
  found: Array<{ title: string; detail: string; kind: BacklogKind; priority: number }>;
}

function isTextFile(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return TEXT_EXT.has(name.slice(dot).toLowerCase());
}

/**
 * Cheap, read-only audit of the repository: git state, TODO/FIXME markers,
 * build freshness and a few structural checks. Never reads .env or secrets.
 */
export async function auditRepo(root: string): Promise<AuditResult> {
  const health: SelfHealth = { node: process.version, typecheck: "unknown" };
  const found: AuditResult["found"] = [];

  // git state (read-only)
  const status = await runCommand({ cmd: "git", args: ["status", "--porcelain", "--branch"] }, root, {
    install: false,
    network: false,
    scripts: false,
  });
  if (!status.blocked && status.exitCode === 0) {
    const lines = status.stdout.split(/\r?\n/).filter(Boolean);
    const head = lines[0] ?? "";
    const branch = /^##\s+([^.\s]+)/.exec(head)?.[1];
    if (branch) health.gitBranch = branch;
    health.gitDirty = lines.length > 1;
  }
  const log = await runCommand({ cmd: "git", args: ["log", "-1", "--pretty=%h %s"] }, root, {
    install: false,
    network: false,
    scripts: false,
  });
  if (!log.blocked && log.exitCode === 0) health.lastCommit = log.stdout.trim().slice(0, 120);

  // build freshness
  const distIndex = join(root, "web", "dist", "index.html");
  try {
    const info = await stat(distIndex);
    health.distAgeMs = Date.now() - info.mtimeMs;
  } catch {
    health.distAgeMs = undefined;
    found.push({
      title: "Build the web bundle",
      detail: "web/dist/index.html is missing, so the server has no UI to serve.",
      kind: "bug",
      priority: 1,
    });
  }

  // TODO / FIXME scan (bounded)
  let files = 0;
  let todos = 0;
  const todoFiles = new Map<string, number>();
  const walk = async (dir: string): Promise<void> => {
    if (files >= MAX_SCAN_FILES) return;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files >= MAX_SCAN_FILES) return;
      if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name));
      } else if (entry.isFile() && isTextFile(entry.name)) {
        files += 1;
        const abs = join(dir, entry.name);
        try {
          const info = await stat(abs);
          if (info.size > MAX_SCAN_BYTES) continue;
          const text = await readFile(abs, "utf8");
          const count = (text.match(/\b(TODO|FIXME|XXX|HACK)\b/g) ?? []).length;
          if (count > 0) {
            todos += count;
            todoFiles.set(relative(root, abs).replace(/\\/g, "/"), count);
          }
        } catch {
          /* binary or unreadable */
        }
      }
    }
  };
  await walk(root);
  health.files = files;
  health.todos = todos;

  if (todos > 0) {
    const top = [...todoFiles.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([file, count]) => `${file} (${count})`)
      .join(", ");
    found.push({
      title: `Resolve ${todos} TODO/FIXME marker${todos === 1 ? "" : "s"}`,
      detail: `Markers found in: ${top}. Pick the highest-value one and close it with a verified change.`,
      kind: "chore",
      priority: 4,
    });
  }

  if (!existsSync(join(root, "web", "src", "components", "ChatModal.tsx"))) {
    found.push({
      title: "Restore the Board Chat UI",
      detail: "web/src/components/ChatModal.tsx is missing from the checkout.",
      kind: "bug",
      priority: 1,
    });
  }

  return { health, found };
}

/** Persisted improvement backlog (workspace/backlog.json). */
export class BacklogStore {
  private items: BacklogItem[] = [];
  private queue: Promise<void> = Promise.resolve();
  private readonly ready: Promise<void>;

  constructor(private readonly filePath = config.dirs.backlog) {
    this.ready = mkdir(dirname(filePath), { recursive: true }).then(() => undefined);
  }

  async load(): Promise<void> {
    await this.ready;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        this.items = parsed
          .filter((entry): entry is BacklogItem => !!entry && typeof entry === "object")
          .map((entry) => ({
            id: String(entry.id ?? uid("item")),
            title: String(entry.title ?? "untitled").slice(0, 160),
            detail: String(entry.detail ?? "").slice(0, 1200),
            kind: (["bug", "test", "docs", "perf", "feature", "security", "chore"] as const).includes(
              entry.kind as BacklogKind,
            )
              ? (entry.kind as BacklogKind)
              : "chore",
            priority: Math.max(1, Math.min(5, Number(entry.priority) || 3)),
            status: (["open", "running", "review", "done", "dismissed"] as const).includes(
              entry.status as BacklogItem["status"],
            )
              ? entry.status
              : "open",
            source: entry.source === "operator" || entry.source === "runtime" ? entry.source : ("audit" as const),
            createdAt: Number(entry.createdAt) || Date.now(),
            updatedAt: Number(entry.updatedAt) || Date.now(),
            ...(entry.branch ? { branch: String(entry.branch) } : {}),
            ...(entry.worktree ? { worktree: String(entry.worktree) } : {}),
            ...(entry.report ? { report: String(entry.report).slice(0, 4000) } : {}),
            ...(entry.diffStat ? { diffStat: String(entry.diffStat).slice(0, 4000) } : {}),
          }))
          .slice(0, 200);
      }
    } catch {
      this.items = [];
    }
  }

  list(): BacklogItem[] {
    return this.items
      .slice()
      .sort((a, b) => a.priority - b.priority || b.updatedAt - a.updatedAt)
      .map((item) => ({ ...item }));
  }

  private persist(): Promise<void> {
    const body = JSON.stringify(this.items, null, 2);
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => writeFile(this.filePath, body, "utf8"))
      .catch(() => undefined);
    return this.queue;
  }

  async upsert(
    input: Omit<BacklogItem, "id" | "createdAt" | "updatedAt" | "status"> & {
      id?: string;
      status?: BacklogItem["status"];
    },
  ): Promise<BacklogItem> {
    const now = Date.now();
    const existing = this.items.find(
      (item) => item.title.toLowerCase() === input.title.toLowerCase(),
    );
    const item: BacklogItem = {
      ...(existing ?? { id: input.id ?? uid("item"), createdAt: now }),
      ...input,
      id: existing?.id ?? input.id ?? uid("item"),
      status: input.status ?? existing?.status ?? "open",
      updatedAt: now,
    };
    this.items = [item, ...this.items.filter((entry) => entry.id !== item.id)].slice(0, 200);
    await this.persist();
    return { ...item };
  }

  async update(id: string, patch: Partial<BacklogItem>): Promise<BacklogItem | undefined> {
    const current = this.items.find((item) => item.id === id);
    if (!current) return undefined;
    const next = { ...current, ...patch, id: current.id, updatedAt: Date.now() };
    this.items = this.items.map((item) => (item.id === id ? next : item));
    await this.persist();
    return { ...next };
  }

  async remove(id: string): Promise<boolean> {
    const before = this.items.length;
    this.items = this.items.filter((item) => item.id !== id);
    if (this.items.length === before) return false;
    await this.persist();
    return true;
  }

  /** Merge audit findings, preserving existing statuses. */
  async mergeAudit(found: AuditResult["found"]): Promise<void> {
    for (const entry of found) {
      await this.upsert({ ...entry, source: "audit" });
    }
  }
}

/* ------------------------------ worktrees ------------------------------ */

export interface Worktree {
  path: string;
  branch: string;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "task";
}

/**
 * Create an isolated git worktree for a self-improvement run. The live checkout
 * is never edited directly; the branch is merged only when the operator asks.
 */
export async function createWorktree(root: string, title: string): Promise<Worktree | { error: string }> {
  const branch = `cado/self-${slug(title)}-${Date.now().toString(36).slice(-4)}`;
  const path = resolve(config.dirs.selfRoot, branch.replace(/[\\/]+/g, "-"));
  await mkdir(config.dirs.selfRoot, { recursive: true });
  const result = await runCommand(
    { cmd: "git", args: ["worktree", "add", "-b", branch, path, "HEAD"] },
    root,
    { install: false, network: false, scripts: false },
  );
  if (result.exitCode !== 0) {
    return { error: result.stderr.trim() || result.stdout.trim() || "git worktree add failed" };
  }
  return { path, branch };
}

export async function removeWorktree(root: string, worktree: Worktree, force = false): Promise<void> {
  await runCommand(
    {
      cmd: "git",
      args: ["worktree", "remove", ...(force ? ["--force"] : []), worktree.path],
    },
    root,
    { install: false, network: false, scripts: false },
  );
  await runCommand({ cmd: "git", args: ["branch", "-D", worktree.branch] }, root, {
    install: false,
    network: false,
    scripts: false,
  });
}

export async function worktreeDiff(worktree: Worktree): Promise<{ stat: string; diff: string }> {
  const stat = await runCommand({ cmd: "git", args: ["diff", "--stat", "HEAD"] }, worktree.path, {
    install: false,
    network: false,
    scripts: false,
  });
  const diff = await runCommand({ cmd: "git", args: ["diff", "HEAD"] }, worktree.path, {
    install: false,
    network: false,
    scripts: false,
  });
  return {
    stat: (stat.stdout || "").trim(),
    diff: (diff.stdout || "").slice(0, 40_000),
  };
}

export function selfEnabled(): boolean {
  return configExtra.self.enabled;
}
