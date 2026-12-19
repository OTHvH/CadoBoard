import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  AuditEntry,
  CapabilityKind,
  CapabilityRequest,
  PermissionView,
  ServerEvent,
} from "../../shared/types.ts";
import { config, configExtra } from "./config.ts";
import { uid } from "./util.ts";

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const MAX_AUDIT = 400;

/** What a fresh scope may do, derived from the configured autonomy level. */
function baseline(): Omit<PermissionView, "scope" | "updatedAt"> {
  const open = configExtra.autonomy !== "ask";
  return {
    exec: open,
    install: open,
    network: open,
    scripts: open,
  };
}

function clone(entry: PermissionView): PermissionView {
  return { ...entry };
}

/**
 * Scoped autonomy grants + the capability-request queue + the command audit
 * trail. Grants live in workspace/permissions.json (gitignored); nothing here
 * ever holds a secret.
 */
export class Permissions {
  private grants: PermissionView[] = [];
  private auditLog: AuditEntry[] = [];
  private readonly pending = new Map<
    string,
    {
      request: CapabilityRequest;
      resolve: (result: { decision: "approved" | "denied" | "expired"; answer?: string }) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly ready: Promise<void>;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly emit: (event: ServerEvent) => void,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {
    this.ready = mkdir(dirname(config.dirs.permissions), { recursive: true }).then(() => undefined);
  }

  async load(): Promise<void> {
    await this.ready;
    try {
      const raw = await readFile(config.dirs.permissions, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        this.grants = parsed
          .filter((entry): entry is PermissionView => !!entry && typeof entry === "object")
          .map((entry) => ({
            scope: String((entry as PermissionView).scope ?? "global"),
            exec: (entry as PermissionView).exec !== false,
            install: (entry as PermissionView).install !== false,
            network: (entry as PermissionView).network !== false,
            scripts: (entry as PermissionView).scripts !== false,
            updatedAt: Number((entry as PermissionView).updatedAt) || Date.now(),
          }))
          .slice(0, 64);
      }
    } catch {
      this.grants = [];
    }
  }

  view(): PermissionView[] {
    return this.grants.map(clone);
  }

  private persist(): Promise<void> {
    const body = JSON.stringify(this.grants, null, 2);
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => writeFile(config.dirs.permissions, body, "utf8"))
      .catch(() => undefined);
    return this.queue;
  }

  private scopeKey(folder?: string): string {
    const clean = (folder ?? "").trim();
    return clean ? `project:${clean.replace(/[\\/]+$/, "")}` : "global";
  }

  grantFor(folder?: string): Omit<PermissionView, "scope" | "updatedAt"> {
    const key = this.scopeKey(folder);
    const exact = this.grants.find((entry) => entry.scope === key);
    if (exact) return { exec: exact.exec, install: exact.install, network: exact.network, scripts: exact.scripts };
    const global = this.grants.find((entry) => entry.scope === "global");
    if (global) return { exec: global.exec, install: global.install, network: global.network, scripts: global.scripts };
    return baseline();
  }

  allows(folder: string | undefined, key: "exec" | "install" | "network" | "scripts"): boolean {
    return this.grantFor(folder)[key];
  }

  async setGrant(
    scope: string,
    patch: Partial<Pick<PermissionView, "exec" | "install" | "network" | "scripts">>,
  ): Promise<PermissionView[]> {
    const clean = scope === "global" ? "global" : this.scopeKey(scope.replace(/^project:/, ""));
    const current = this.grantFor(clean === "global" ? undefined : clean.slice("project:".length));
    const next: PermissionView = {
      scope: clean,
      exec: patch.exec ?? current.exec,
      install: patch.install ?? current.install,
      network: patch.network ?? current.network,
      scripts: patch.scripts ?? current.scripts,
      updatedAt: Date.now(),
    };
    this.grants = [next, ...this.grants.filter((entry) => entry.scope !== clean)].slice(0, 64);
    await this.persist();
    this.emit({ type: "permissions", permissions: this.view() });
    return this.view();
  }

  /** Oldest pending request, for the UI card. */
  pendingView(): CapabilityRequest | null {
    for (const entry of this.pending.values()) return { ...entry.request };
    return null;
  }

  /**
   * A chip needs something it does not have. Pause the run until the operator
   * answers; a timeout expires the request instead of hanging forever.
   */
  request(input: {
    kind: CapabilityKind;
    need: string;
    reason: string;
    folder?: string;
    detail?: string;
    conversationId?: string;
  }): Promise<{ decision: "approved" | "denied" | "expired"; answer?: string }> {
    const request: CapabilityRequest = {
      id: uid("cap"),
      kind: input.kind,
      need: input.need.slice(0, 160),
      reason: input.reason.slice(0, 600),
      ...(input.folder ? { folder: input.folder } : {}),
      ...(input.detail ? { detail: input.detail.slice(0, 300) } : {}),
      createdAt: Date.now(),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      status: "pending",
    };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(request.id);
        if (!entry) return;
        this.pending.delete(request.id);
        request.status = "expired";
        this.emit({ type: "capability", request: this.pendingView() });
        entry.resolve({ decision: "expired" });
      }, this.timeoutMs);
      timer.unref?.();

      this.pending.set(request.id, { request, resolve, timer });
      this.emit({ type: "capability", request: this.pendingView() });
    });
  }

  async resolveRequest(
    id: string,
    decision: "allow" | "deny",
    scope: "once" | "project" = "once",
    rawAnswer?: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    const entry = this.pending.get(id);
    if (!entry) return { ok: false, reason: "no such capability request (it may have expired)" };
    clearTimeout(entry.timer);
    this.pending.delete(id);
    const approved = decision === "allow";
    entry.request.status = approved ? "approved" : "denied";
    const answer =
      typeof rawAnswer === "string" && rawAnswer.trim()
        ? rawAnswer.trim().slice(0, 600)
        : undefined;

    if (approved && scope === "project") {
      const kind = entry.request.kind;
      const patch =
        kind === "install"
          ? { install: true, exec: true }
          : kind === "network"
            ? { network: true }
            : kind === "exec"
              ? { exec: true }
              : kind === "write"
                ? { exec: true }
                : {};
      if (Object.keys(patch).length > 0) {
        await this.setGrant(
          entry.request.folder ? `project:${entry.request.folder}` : "global",
          patch,
        );
      }
    }

    this.emit({ type: "capability", request: this.pendingView() });
    entry.resolve({ decision: approved ? "approved" : "denied", ...(answer ? { answer } : {}) });
    return { ok: true };
  }

  /** Deny everything still waiting (used on shutdown/reset). */
  expireAll(): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.request.status = "expired";
      this.pending.delete(id);
      entry.resolve({ decision: "expired" });
    }
    this.emit({ type: "capability", request: null });
  }

  async audit(entry: Omit<AuditEntry, "at"> & { at?: number }): Promise<void> {
    const record: AuditEntry = { ...entry, at: entry.at ?? Date.now() };
    this.auditLog.push(record);
    if (this.auditLog.length > MAX_AUDIT) {
      this.auditLog.splice(0, this.auditLog.length - MAX_AUDIT);
    }
    this.emit({ type: "audit", audit: this.auditView() });
    const line = JSON.stringify(record) + "\n";
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => appendFile(config.dirs.audit, line, "utf8"))
      .catch(() => undefined);
  }

  auditView(): AuditEntry[] {
    return this.auditLog.slice(-120).map((entry) => ({ ...entry }));
  }
}
