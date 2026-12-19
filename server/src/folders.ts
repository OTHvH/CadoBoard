import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import type { FolderView } from "../../shared/types.ts";

const MAX_FOLDERS = 24;
const MAX_FILE_BYTES = 200_000;
const MAX_READ_CHARS = 16_000;
const MAX_LIST_ENTRIES = 120;
const SKIP_NAMES = new Set([".git", "node_modules", ".snapshots", ".ssh", ".aws", ".npmrc", ".netrc"]);

function protectedName(name: string): boolean {
  const lower = name.toLowerCase();
  return SKIP_NAMES.has(lower) || lower === ".env" || lower.startsWith(".env.");
}

interface DirEntry {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

function isWindows(): boolean {
  return process.platform === "win32";
}

function normPath(value: string): string {
  const base = resolve(value);
  return isWindows() ? base.toLowerCase() : base;
}

function samePath(a: string, b: string): boolean {
  return normPath(a) === normPath(b);
}

/** True only for a path strictly inside parent. */
function isInside(parent: string, child: string): boolean {
  const rel = relative(normPath(parent), normPath(child));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function projectedPath(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // A dangling link also produces ENOENT from realpath.
    if (await entryAt(target)) throw error;
    const parent = dirname(target);
    if (parent === target) throw error;
    return join(await projectedPath(parent), basename(target));
  }
}

async function entryAt(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function expandHome(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(homedir(), raw.slice(2));
  return raw;
}

function cloneFolder(folder: FolderView): FolderView {
  return { ...folder, preview: [...folder.preview] };
}

async function inspectFolder(path: string): Promise<{ fileCount: number; preview: string[] }> {
  let entries: DirEntry[];
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return { fileCount: 0, preview: [] };
  }

  const visible = entries.filter((entry) => !protectedName(entry.name));
  const preview = visible
    .slice()
    .sort((a, b) => {
      const dirDiff = Number(b.isDirectory()) - Number(a.isDirectory());
      return dirDiff !== 0 ? dirDiff : a.name.localeCompare(b.name);
    })
    .slice(0, 8)
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));

  let fileCount = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (fileCount >= 600) return;
    let list: DirEntry[];
    try {
      list = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of list) {
      if (fileCount >= 600) return;
      if (protectedName(entry.name)) continue;
      if (entry.isDirectory()) {
        if (depth < 2) await walk(join(dir, entry.name), depth + 1);
      } else {
        fileCount += 1;
      }
    }
  };
  await walk(path, 0);

  return { fileCount, preview };
}

export interface EnsureFolderResult {
  ok: boolean;
  folder?: FolderView;
  created?: boolean;
  reason?: string;
}

/**
 * Recent build folders chosen by the operator. Persisted locally in
 * workspace/folders.json; chat history itself lives in archive/chats.jsonl.
 */
export class FolderStore {
  private folders: FolderView[] = [];
  private readonly forbiddenRoots: string[];
  private queue: Promise<void> = Promise.resolve();
  private readonly ready: Promise<void>;
  private readonly home = resolve(homedir());

  constructor(
    private readonly filePath: string,
    private readonly appRoot: string,
  ) {
    this.ready = mkdir(dirname(filePath), { recursive: true }).then(() => undefined);

    const forbidden = [resolve(appRoot)];
    if (isWindows()) {
      for (const key of ["WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"]) {
        const value = process.env[key];
        if (value) forbidden.push(resolve(value));
      }
    } else {
      for (const dir of ["/etc", "/usr", "/bin", "/sbin", "/boot", "/sys", "/proc", "/dev"]) {
        forbidden.push(resolve(dir));
      }
    }
    this.forbiddenRoots = [...new Set(forbidden.map((entry) => resolve(entry)))];
  }

  async load(): Promise<FolderView[]> {
    await this.ready;
    if (!existsSync(this.filePath)) {
      this.folders = [];
      return this.list();
    }

    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const entries = Array.isArray(parsed) ? parsed : [];
      const seen = new Set<string>();
      const out: FolderView[] = [];
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const item = entry as Partial<FolderView>;
        if (typeof item.path !== "string" || !item.path.trim()) continue;
        const key = normPath(item.path);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          path: resolve(item.path),
          name: typeof item.name === "string" && item.name ? item.name : basename(item.path),
          fileCount: typeof item.fileCount === "number" ? Math.max(0, Math.round(item.fileCount)) : 0,
          preview: Array.isArray(item.preview)
            ? item.preview.filter((name): name is string => typeof name === "string").slice(0, 8)
            : [],
          exists: existsSync(item.path),
          addedAt: typeof item.addedAt === "number" ? item.addedAt : Date.now(),
          lastUsedAt: typeof item.lastUsedAt === "number" ? item.lastUsedAt : Date.now(),
        });
        if (out.length >= MAX_FOLDERS) break;
      }
      this.folders = out.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    } catch {
      this.folders = [];
    }
    return this.list();
  }

  list(): FolderView[] {
    return this.folders
      .slice()
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .map(cloneFolder);
  }

  private persist(): Promise<void> {
    const body = JSON.stringify(this.folders, null, 2);
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => writeFile(this.filePath, body, "utf8"))
      .catch(() => undefined);
    return this.queue;
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  private checkPath(target: string, raw: string): string | null {
    if (isWindows() && /^[a-zA-Z]:$/.test(raw)) {
      return "pick a folder inside a drive, not the drive itself";
    }
    // Self-improvement worktrees live under workspace/self and are allowed even
    // though the app root is otherwise protected.
    const selfRoot = join(resolve(this.appRoot), "workspace", "self");
    if (samePath(target, selfRoot) || isInside(selfRoot, target)) return null;
    const driveRoot = resolve(parse(target).root);
    if (samePath(target, driveRoot)) {
      return "pick a folder inside a drive, not the drive root";
    }
    if (samePath(target, this.home)) {
      return "pick or create a subfolder instead of your home folder";
    }
    for (const dir of this.forbiddenRoots) {
      if (samePath(target, dir) || isInside(dir, target) || isInside(target, dir)) {
        return `that folder is protected (${dir}) — pick a project folder outside it`;
      }
    }
    return null;
  }

  /**
   * Validate a path typed by the operator, create the folder if needed, and
   * remember it as the most recently used build folder.
   */
  async ensure(rawPath: string): Promise<EnsureFolderResult> {
    const initial = stripQuotes(String(rawPath ?? ""));
    if (!initial) return { ok: false, reason: "type a folder path first" };
    if (initial.length > 400) return { ok: false, reason: "folder path is too long" };

    const expanded = expandHome(initial);
    if (!isAbsolute(expanded) || (isWindows() && !/^[a-z]:[\\/]/i.test(expanded))) {
      return {
        ok: false,
        reason: isWindows()
          ? "use a full path like C:\\Users\\you\\Projects\\my-game"
          : "use a full path like /home/you/projects/my-game",
      };
    }

    let target = resolve(expanded);
    if (target.length > 240) return { ok: false, reason: "folder path is too long (max 240 characters)" };

    const blocked = this.checkPath(target, initial);
    if (blocked) return { ok: false, reason: blocked };

    let created: boolean;
    try {
      target = await projectedPath(target);
      const protectedPath = this.checkPath(target, initial);
      if (protectedPath) return { ok: false, reason: protectedPath };
      const info = await entryAt(target);
      if (info && !info.isDirectory()) return { ok: false, reason: "a file already exists at that path" };
      created = !info && !!(await mkdir(target, { recursive: true }));
    } catch (error) {
      return { ok: false, reason: `cannot open folder: ${(error as Error).message}` };
    }

    const { fileCount, preview } = await inspectFolder(target);
    const now = Date.now();
    const existing = this.folders.find((entry) => samePath(entry.path, target));
    const view: FolderView = {
      path: target,
      name: basename(target) || target,
      fileCount,
      preview,
      exists: true,
      addedAt: existing?.addedAt ?? now,
      lastUsedAt: now,
    };

    this.folders = [view, ...this.folders.filter((entry) => !samePath(entry.path, target))].slice(
      0,
      MAX_FOLDERS,
    );
    await this.persist();
    return { ok: true, folder: cloneFolder(view), created };
  }

  async remove(rawPath: string): Promise<boolean> {
    const raw = stripQuotes(String(rawPath ?? ""));
    if (!raw) return false;
    const resolved = resolve(expandHome(raw));
    const before = this.folders.length;
    this.folders = this.folders.filter(
      (entry) => !samePath(entry.path, resolved) && entry.path !== raw,
    );
    if (this.folders.length === before) return false;
    await this.persist();
    return true;
  }
}

/**
 * File access scoped to one active build folder. Every path is resolved
 * inside the root (including symlink checks) so agents cannot leave it.
 */
export class ScopedFolder {
  private readonly written = new Set<string>();

  constructor(readonly root: string) {}

  files(): string[] {
    return [...this.written];
  }

  private async resolveTarget(
    rawPath: string,
    allowRoot: boolean,
  ): Promise<{ abs: string; rel: string }> {
    const raw = rawPath.trim().replace(/\\/g, "/");
    const parts = raw.split("/").filter((part) => part && part !== ".");
    if (raw.startsWith("/") || parts.some((part) =>
      part === ".." || protectedName(part) || /[:\x00-\x1f]/.test(part) ||
      (isWindows() && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))),
    )) throw new Error("use a project-relative path without protected names");
    if (!allowRoot && !parts.length) throw new Error("path must name a file inside the active folder");
    if (!samePath(await realpath(this.root), this.root)) throw new Error("build folder has moved");
    let abs = this.root;
    for (const part of parts) {
      abs = join(abs, part);
      const info = await entryAt(abs);
      if (info && (info.isSymbolicLink() || !samePath(await realpath(abs), abs))) {
        throw new Error("linked or aliased paths are blocked in build folders");
      }
      if (!info) break;
    }
    return { abs: join(this.root, ...parts), rel: parts.join("/") };
  }

  async list(relPath = ""): Promise<string> {
    const target = await this.resolveTarget(relPath, true);
    let entries: DirEntry[];
    try {
      entries = await readdir(target.abs, { withFileTypes: true });
    } catch (error) {
      throw new Error(`cannot list ${target.rel || "."}: ${(error as Error).message}`);
    }
    const sorted = entries
      .filter((entry) => !protectedName(entry.name))
      .sort((a, b) => {
        const dirDiff = Number(b.isDirectory()) - Number(a.isDirectory());
        return dirDiff !== 0 ? dirDiff : a.name.localeCompare(b.name);
      });
    const lines = sorted
      .slice(0, MAX_LIST_ENTRIES)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    const label = target.rel || ".";
    if (lines.length === 0) return `files in ${label}: (empty)`;
    const suffix = sorted.length > MAX_LIST_ENTRIES ? `\n… (${sorted.length - MAX_LIST_ENTRIES} more)` : "";
    return `files in ${label}:\n${lines.join("\n")}${suffix}`;
  }

  /**
   * A real on-disk snapshot (path, size, mtime) taken at the start of a run.
   * Pinned to the blackboard so follow-ups answer "what is in the folder" from
   * disk instead of from the files this run happened to write.
   */
  async tree(opts: { depth?: number; limit?: number } = {}): Promise<string> {
    const maxDepth = Math.max(1, Math.min(4, opts.depth ?? 3));
    const limit = Math.max(1, Math.min(400, opts.limit ?? 160));
    const lines: string[] = [];
    let truncated = false;

    const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
      if (lines.length >= limit) {
        truncated = true;
        return;
      }
      let entries: DirEntry[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => {
        const dirDiff = Number(b.isDirectory()) - Number(a.isDirectory());
        return dirDiff !== 0 ? dirDiff : a.name.localeCompare(b.name);
      });
      for (const entry of entries) {
        if (lines.length >= limit) {
          truncated = true;
          return;
        }
        if (protectedName(entry.name)) continue;
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          lines.push(`${childRel}/`);
          if (depth < maxDepth) await walk(abs, childRel, depth + 1);
        } else if (entry.isFile()) {
          try {
            const info = await lstat(abs);
            const stamp = new Date(info.mtimeMs).toISOString().slice(0, 16).replace("T", " ");
            lines.push(`${childRel} (${info.size} B, ${stamp})`);
          } catch {
            lines.push(childRel);
          }
        }
      }
    };

    await walk(this.root, "", 1);
    if (lines.length === 0) return "(the folder is empty)";
    const suffix = truncated ? `\n… truncated at ${limit} entries` : "";
    return lines.join("\n") + suffix;
  }

  async read(relPath: string): Promise<string> {
    const target = await this.resolveTarget(relPath, false);
    const info = await lstat(target.abs);
    if (!info.isFile() || info.nlink !== 1) throw new Error("only regular, unlinked text files can be read");
    const file = await open(target.abs, "r");
    try {
      const buffer = Buffer.alloc(MAX_READ_CHARS + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead > MAX_READ_CHARS) throw new Error("file exceeds the read limit");
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead)) || "(empty file)";
    } finally {
      await file.close();
    }
  }

  async write(relPath: string, content: string, createOnly = false): Promise<{ path: string; bytes: number }> {
    if (typeof content !== "string") throw new Error("content must be a string");
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MAX_FILE_BYTES) {
      throw new Error(`file is too large (max ${MAX_FILE_BYTES.toLocaleString()} bytes)`);
    }
    const target = await this.resolveTarget(relPath, false);
    await mkdir(dirname(target.abs), { recursive: true });
    await this.resolveTarget(relPath, false);
    if (createOnly) {
      await writeFile(target.abs, content, { encoding: "utf8", flag: "wx" });
    } else {
      const temp = join(dirname(target.abs), `.cado-${randomUUID()}.tmp`);
      try {
        await writeFile(temp, content, { encoding: "utf8", flag: "wx" });
        await rename(temp, target.abs);
      } finally {
        await rm(temp, { force: true });
      }
    }
    this.written.add(target.rel);
    return { path: target.rel, bytes };
  }
}
