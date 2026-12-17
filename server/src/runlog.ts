import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ServerEvent } from "../../shared/types.ts";

/** Every broadcast event is also appended to runs/<session>.jsonl for replay. */
export class RunLog {
  private readonly path: string;
  private ready: Promise<void>;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.path = join(dir, `${stamp}.jsonl`);
    this.ready = mkdir(dir, { recursive: true }).then(() => undefined);
  }

  write(event: ServerEvent): void {
    const line = `${JSON.stringify({ at: Date.now(), event })}\n`;
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => appendFile(this.path, line, "utf8"))
      .catch(() => undefined);
  }
}
