interface Entry {
  value: string;
  by: string;
  at: number;
}

/**
 * RAM. The shared blackboard every chip can read from and write to.
 * The digest is what a small agent actually receives, which is how context
 * gets narrowed: bigger agents summarise, smaller agents see a slice.
 */
export class Blackboard {
  private readonly entries = new Map<string, Entry>();
  private order: string[] = [];

  constructor(private readonly onChange?: () => void) {}

  set(key: string, value: string, by: string): void {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (!this.entries.has(key)) this.order.push(key);
    this.entries.set(key, { value: trimmed, by, at: Date.now() });
    this.onChange?.();
  }

  get(key: string): string | undefined {
    return this.entries.get(key)?.value;
  }

  keys(): string[] {
    return [...this.order];
  }

  /** Newest first, capped: the cache of recent data the board is holding. */
  list(limit = 40): { key: string; value: string; by: string; at: number }[] {
    const out: { key: string; value: string; by: string; at: number }[] = [];
    for (let i = this.order.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const key = this.order[i];
      const entry = this.entries.get(key);
      if (entry) out.push({ key, ...entry });
    }
    return out;
  }

  clear(): void {
    this.entries.clear();
    this.order = [];
    this.onChange?.();
  }

  /** Recent entries, oldest first, capped by characters. */
  digest(limit = 2600, prefix?: string): string {
    const keys = this.order.filter((key) => (prefix ? key.startsWith(prefix) : true));
    const lines: string[] = [];
    let used = 0;

    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i];
      const entry = this.entries.get(key);
      if (!entry) continue;
      const line = `- [${key}] (${entry.by}) ${entry.value}`;
      if (used + line.length > limit) break;
      lines.unshift(line);
      used += line.length;
    }

    return lines.length > 0 ? lines.join("\n") : "(blackboard empty)";
  }

  notes(): string[] {
    return this.order
      .filter((key) => key.startsWith("result:"))
      .map((key) => this.entries.get(key)?.value ?? "")
      .filter(Boolean);
  }
}
