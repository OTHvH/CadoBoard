import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface AgentManifest {
  id: string;
  name: string;
  role: string;
  kind: string;
  slot?: string;
  system: string;
  tools: string[];
  generated?: boolean;
  /** Let the model use the gateway's built-in web lookup on its turns. */
  web?: boolean;
}

/**
 * Loads the agent roster from disk. Base chips come from agents/, fabricated
 * peripherals from workspace/peripherals/. A bad manifest is counted and
 * skipped — it never takes the board down.
 */
export class Registry {
  readonly agents = new Map<string, AgentManifest>();
  failures = 0;
  lastError?: string;

  constructor(private readonly dirs: { agents: string; peripherals: string }) {}

  async load(): Promise<{ added: string[]; removed: string[] }> {
    const previous = new Set(this.agents.keys());
    const next = new Map<string, AgentManifest>();
    this.failures = 0;

    await this.readDir(this.dirs.agents, next, false);
    await this.readDir(this.dirs.peripherals, next, true);

    this.agents.clear();
    for (const [id, manifest] of next) this.agents.set(id, manifest);

    const added = [...next.keys()].filter((id) => !previous.has(id));
    const removed = [...previous].filter((id) => !next.has(id));
    return { added, removed };
  }

  private async readDir(
    dir: string,
    target: Map<string, AgentManifest>,
    generated: boolean,
  ): Promise<void> {
    if (!existsSync(dir)) return;

    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
    } catch {
      return;
    }

    for (const file of files) {
      try {
        const raw = await readFile(join(dir, file), "utf8");
        const parsed = JSON.parse(raw);

        const entries: any[] = Array.isArray(parsed) ? parsed : [parsed];
        for (const entry of entries) {
          const manifest = this.validate(entry, generated);
          if (!manifest) continue;
          if (target.has(manifest.id)) continue;
          target.set(manifest.id, manifest);
        }
      } catch (error) {
        this.failures += 1;
        this.lastError = `${file}: ${(error as Error).message}`;
      }
    }
  }

  private validate(entry: any, generated: boolean): AgentManifest | null {
    if (!entry || typeof entry !== "object") return null;
    const { id, name, role, kind, system, slot, tools, web } = entry;

    if (typeof id !== "string" || !/^[a-z0-9-]{2,32}$/.test(id)) return null;
    if (typeof name !== "string" || name.length === 0) return null;
    if (typeof role !== "string" || role.length === 0) return null;
    if (typeof system !== "string" || system.length < 10) return null;

    return {
      id,
      name: name.slice(0, 48),
      role: role.slice(0, 200),
      kind: typeof kind === "string" ? kind : "chip",
      slot: typeof slot === "string" ? slot : undefined,
      system,
      tools: Array.isArray(tools) ? tools.filter((t) => typeof t === "string") : [],
      generated,
      web: web === true,
    };
  }
}

/* --------------------------- free subagents --------------------------- */

export interface SubagentManifest {
  id: string;
  name: string;
  role: string;
  /** Default keyless free model on the Kilo AI Gateway. */
  model: string;
  system: string;
}

/**
 * Loads the free subagent roster from subagents/*.json. Missing or malformed
 * manifests are skipped; the rest of the board still boots.
 */
export async function loadSubagents(dir: string): Promise<Map<string, SubagentManifest>> {
  const out = new Map<string, SubagentManifest>();
  if (!existsSync(dir)) return out;

  let files: string[];
  try {
    files = (await readdir(dir)).filter((file) => file.endsWith(".json")).sort();
  } catch {
    return out;
  }

  for (const file of files) {
    try {
      const raw = await readFile(join(dir, file), "utf8");
      const parsed = JSON.parse(raw);
      const entries: any[] = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const { id, name, role, model, system } = entry;
        if (typeof id !== "string" || !/^[a-z0-9-]{2,32}$/.test(id)) continue;
        if (typeof name !== "string" || !name.trim()) continue;
        if (typeof role !== "string" || !role.trim()) continue;
        if (typeof model !== "string" || !model.trim()) continue;
        if (typeof system !== "string" || system.length < 20) continue;
        if (out.has(id)) continue;
        out.set(id, {
          id,
          name: name.trim().slice(0, 48),
          role: role.trim().slice(0, 200),
          model: model.trim().slice(0, 140),
          system,
        });
      }
    } catch {
      // A bad subagent file never takes the board down.
    }
  }

  return out;
}
