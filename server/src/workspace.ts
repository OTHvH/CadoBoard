import { mkdir, readdir, readFile, rm, writeFile, cp, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WorkspaceSnapshot } from "../../shared/types.ts";
import { slug, uid } from "./util.ts";

export interface PeripheralFile {
  id: string;
  name: string;
  role: string;
  brief: string;
  slot: string;
  by: string;
  createdAt: number;
  system: string;
}

const MAX_SNAPSHOTS = 30;

/**
 * The workspace is the only place agents may write to. Everything they
 * fabricate lands here, and every mutation is snapshotted first so the board
 * can be rolled back to any earlier state.
 */
export class Workspace {
  readonly peripheralsDir: string;
  readonly protocolsDir: string;
  private readonly snapshotsDir: string;

  constructor(private readonly root: string) {
    this.peripheralsDir = join(root, "peripherals");
    this.protocolsDir = join(root, "protocols");
    this.snapshotsDir = join(root, ".snapshots");
  }

  async init(): Promise<void> {
    await mkdir(this.peripheralsDir, { recursive: true });
    await mkdir(this.protocolsDir, { recursive: true });
    await mkdir(this.snapshotsDir, { recursive: true });
  }

  async listPeripherals(): Promise<PeripheralFile[]> {
    if (!existsSync(this.peripheralsDir)) return [];
    const files = (await readdir(this.peripheralsDir)).filter((f) => f.endsWith(".json"));
    const out: PeripheralFile[] = [];
    for (const file of files) {
      try {
        const raw = await readFile(join(this.peripheralsDir, file), "utf8");
        const parsed = JSON.parse(raw) as PeripheralFile;
        if (parsed?.id && parsed?.name && parsed?.role) out.push(parsed);
      } catch {
        // A malformed peripheral is reported by the registry, not here.
      }
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  async writePeripheral(input: {
    name: string;
    role: string;
    brief: string;
    slot: string;
    by: string;
  }): Promise<PeripheralFile> {
    const file: PeripheralFile = {
      id: await this.uniqueId(input.name),
      name: input.name.slice(0, 48),
      role: input.role.slice(0, 300),
      brief: input.brief.slice(0, 300),
      slot: input.slot,
      by: input.by,
      createdAt: Date.now(),
      system: [
        `You are ${input.name}, a peripheral agent on the CadoBoard bus, fabricated by ${input.by}.`,
        input.role,
        "You receive narrow tasks from CPU0 and answer with one concrete, useful result.",
        "Keep replies under 90 words. No preamble.",
      ].join(" "),
    };

    await writeFile(join(this.peripheralsDir, `${file.id}.json`), JSON.stringify(file, null, 2), "utf8");
    return file;
  }

  private async uniqueId(name: string): Promise<string> {
    const base = slug(name) || uid("periph");
    let id = base;
    for (let suffix = 2; existsSync(join(this.peripheralsDir, `${id}.json`)); suffix += 1) {
      id = `${base}-${suffix}`;
    }
    return id;
  }

  async snapshot(label: string): Promise<WorkspaceSnapshot> {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const dir = join(this.snapshotsDir, id);
    await mkdir(dir, { recursive: true });

    let files = 0;
    for (const sub of ["peripherals", "protocols"]) {
      const source = join(this.root, sub);
      if (!existsSync(source)) continue;
      const entries = await readdir(source);
      files += entries.length;
      await cp(source, join(dir, sub), { recursive: true });
    }

    const meta: WorkspaceSnapshot = { id, at: Date.now(), label: label.slice(0, 80), files };
    await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");

    await this.prune();
    return meta;
  }

  async revert(snapshotId: string): Promise<void> {
    const dir = join(this.snapshotsDir, snapshotId);
    if (!existsSync(dir)) throw new Error(`snapshot ${snapshotId} not found`);

    for (const sub of ["peripherals", "protocols"]) {
      const target = join(this.root, sub);
      await rm(target, { recursive: true, force: true });
      const source = join(dir, sub);
      if (existsSync(source)) await cp(source, target, { recursive: true });
      else await mkdir(target, { recursive: true });
    }
  }

  async listSnapshots(): Promise<WorkspaceSnapshot[]> {
    if (!existsSync(this.snapshotsDir)) return [];
    const dirs = await readdir(this.snapshotsDir);
    const out: WorkspaceSnapshot[] = [];

    for (const entry of dirs) {
      const metaPath = join(this.snapshotsDir, entry, "meta.json");
      try {
        const raw = await readFile(metaPath, "utf8");
        out.push(JSON.parse(raw) as WorkspaceSnapshot);
      } catch {
        // ignore partial snapshots
      }
    }

    return out.sort((a, b) => b.at - a.at);
  }

  async latestSnapshot(): Promise<WorkspaceSnapshot | undefined> {
    return (await this.listSnapshots())[0];
  }

  /**
   * Slots that exist on the board but hold no chip yet. PCIE-1 is permanently
   * occupied by the NVMe archive card; PCIE-2 is the free hot-plug lane.
   */
  freeSlots(used: string[]): string[] {
    return ["PCIE-2"].filter((slot) => !used.includes(slot));
  }

  private async prune(): Promise<void> {
    const dirs = await readdir(this.snapshotsDir);
    if (dirs.length <= MAX_SNAPSHOTS) return;

    const withTime: { dir: string; at: number }[] = [];
    for (const dir of dirs) {
      try {
        const info = await stat(join(this.snapshotsDir, dir));
        withTime.push({ dir, at: info.mtimeMs });
      } catch {
        /* skip */
      }
    }

    withTime.sort((a, b) => a.at - b.at);
    for (const entry of withTime.slice(0, withTime.length - MAX_SNAPSHOTS)) {
      await rm(join(this.snapshotsDir, entry.dir), { recursive: true, force: true });
    }
  }
}
