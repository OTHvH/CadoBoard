import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RunEvidence } from "../../shared/types.ts";
import { configExtra } from "./config.ts";

export interface BenchRequest {
  cmd: string;
  args?: string[];
  /** Optional subfolder inside the project root. */
  cwd?: string;
  timeoutMs?: number;
  /** Explicit network grant for this command. Installs imply it. */
  net?: boolean;
  agent?: string;
}

export interface BenchResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  command: string;
  cwd: string;
  timedOut?: boolean;
  /** Present when the request was refused before running. */
  blocked?: string;
  evidence: RunEvidence;
}

const NODE_LIKE = new Set(["node", "nodejs"]);
const PYTHON_LIKE = new Set(["python", "python3", "py"]);
const NPM_INSTALL = new Set(["install", "i", "ci", "add"]);
const NPM_READ = new Set(["run", "run-script", "test", "start", "ls", "list", "outdated", "--version", "-v"]);
const GIT_OK = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "branch",
  "add",
  "commit",
  "checkout",
  "switch",
  "worktree",
  "merge",
  "apply",
  "restore",
  "stash",
]);

const SAFE_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "windir",
  "COMSPEC",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "NODE_ENV",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
];

function cleanEnv(net: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // Never inherit provider keys, tokens or .env values.
  if (!net) {
    const dead = "http://127.0.0.1:9";
    env.HTTP_PROXY = dead;
    env.HTTPS_PROXY = dead;
    env.http_proxy = dead;
    env.https_proxy = dead;
    env.NO_PROXY = "";
    env.no_proxy = "";
    env.npm_config_offline = "true";
    env.NODE_OPTIONS = "--no-warnings";
  }
  return env;
}

function baseName(cmd: string): string {
  return cmd.replace(/\\/g, "/").split("/").pop()?.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "") ?? "";
}

/** True only when `target` is strictly inside `root` (or equal to it). */
function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function badToken(value: string): boolean {
  return (
    value.length === 0 ||
    value.length > 500 ||
    /[\0\r\n"&|<>^]/.test(value)
  );
}

/** Resolve a script argument against the project root, refusing escapes. */
function resolveInside(root: string, raw: string): string | null {
  const target = resolve(root, raw);
  return inside(root, target) ? target : null;
}

function npmCli(): string | null {
  const candidates = [
    join(process.execPath, "..", "node_modules", "npm", "bin", "npm-cli.js"),
    join(process.execPath, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return resolve(candidate);
  }
  return null;
}

interface Plan {
  exe: string;
  argv: string[];
  cwd: string;
  net: boolean;
  install: boolean;
}

/**
 * Turn a request into an argv plan. No shell is ever used, and every command
 * comes from a small allowlist. Anything else is refused with a reason.
 */
export function planCommand(
  request: BenchRequest,
  root: string,
  grants: { install: boolean; network: boolean; scripts: boolean },
): { plan?: Plan; blocked?: string } {
  const rawCmd = String(request.cmd ?? "").trim();
  const cmd = baseName(rawCmd);
  const args = Array.isArray(request.args) ? request.args.map((arg) => String(arg)) : [];
  if (!cmd) return { blocked: "no command given" };
  if (args.some(badToken)) return { blocked: "an argument contains a forbidden character" };

  const cwdRaw = String(request.cwd ?? "").trim();
  const cwd = cwdRaw ? resolveInside(root, cwdRaw) : root;
  if (!cwd) return { blocked: "working directory must stay inside the project folder" };
  if (!inside(root, cwd)) return { blocked: "working directory must stay inside the project folder" };

  const wantsNet = request.net === true || (cmd === "npm" && NPM_INSTALL.has((args[0] ?? "").toLowerCase()));
  if (wantsNet && !configExtra.bench.allowNetwork) {
    return { blocked: "network access is disabled for the bench (BENCH_NETWORK=0)" };
  }

  if (NODE_LIKE.has(cmd)) {
    if (
      args.some(
        (arg) =>
          arg === "-e" ||
          arg === "--eval" ||
          arg === "-p" ||
          arg === "--print" ||
          arg.startsWith("--eval=") ||
          arg.startsWith("--print="),
      )
    ) {
      return { blocked: "inline node code (-e/--eval) is not allowed; write a file and run it" };
    }
    const script = args.find((arg) => !arg.startsWith("-"));
    if (!script) return { blocked: "node needs a script file (node --check <file> or node <file>)" };
    const target = resolveInside(cwd, script);
    if (!target) return { blocked: "the script must be inside the project folder" };
    return { plan: { exe: process.execPath, argv: args, cwd, net: wantsNet, install: false } };
  }

  if (cmd === "npm") {
    const sub = (args[0] ?? "").toLowerCase();
    if (!sub) return { blocked: "npm needs a subcommand" };
    if (NPM_INSTALL.has(sub)) {
      if (!configExtra.bench.allowInstall) {
        return { blocked: "package installation is disabled for the bench (BENCH_INSTALL=0)" };
      }
      if (!grants.install) return { blocked: "installing packages is not granted for this folder" };
      const extra = args.slice(1);
      if (extra.some((arg) => arg === "-g" || arg === "--global" || arg === "--prefix")) {
        return { blocked: "global installs are not allowed; install inside the project" };
      }
      const argv = ["install", ...extra.filter((arg) => arg !== "--no-audit" && arg !== "--no-fund")];
      if (!grants.scripts) argv.push("--ignore-scripts");
      argv.push("--no-audit", "--no-fund");
      const cli = npmCli();
      if (!cli) return { blocked: "npm-cli.js was not found next to the running node" };
      return { plan: { exe: process.execPath, argv: [cli, ...argv], cwd, net: true, install: true } };
    }
    if (!NPM_READ.has(sub)) return { blocked: `npm ${sub} is not allowed (install, run, test, start only)` };
    if (sub === "run" || sub === "run-script") {
      const script = args[1];
      if (!script || !/^[a-zA-Z0-9:._-]{1,80}$/.test(script)) {
        return { blocked: "npm run needs a script name from package.json" };
      }
    }
    const cli = npmCli();
    if (!cli) return { blocked: "npm-cli.js was not found next to the running node" };
    return {
      plan: { exe: process.execPath, argv: [cli, ...args], cwd, net: wantsNet, install: false },
    };
  }

  if (cmd === "npx") {
    if (!args.includes("--no-install")) {
      return { blocked: "npx must use --no-install (nothing is downloaded)" };
    }
    const cli = npmCli()?.replace(/npm-cli\.js$/, "npx-cli.js");
    if (!cli || !existsSync(cli)) return { blocked: "npx-cli.js was not found next to the running node" };
    return { plan: { exe: process.execPath, argv: [cli, ...args], cwd, net: wantsNet, install: false } };
  }

  if (PYTHON_LIKE.has(cmd)) {
    const script = args.find((arg) => !arg.startsWith("-"));
    if (!script) return { blocked: "python needs a script file" };
    const target = resolveInside(cwd, script);
    if (!target) return { blocked: "the script must be inside the project folder" };
    return { plan: { exe: rawCmd, argv: args, cwd, net: wantsNet, install: false } };
  }

  if (cmd === "git") {
    const sub = (args[0] ?? "").toLowerCase();
    if (!GIT_OK.has(sub)) return { blocked: `git ${sub || "(none)"} is not allowed` };
    return { plan: { exe: "git", argv: args, cwd, net: wantsNet, install: false } };
  }

  return { blocked: `command "${cmd}" is not on the allowlist (node, npm, npx --no-install, python, git)` };
}

function capText(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return value.slice(0, limit) + `\n… (${value.length - limit} chars truncated)`;
}

/**
 * Run one command for a chip. Returns stdout/stderr/exit code and a compact
 * evidence record; never throws for a failed command.
 */
export async function runCommand(
  request: BenchRequest,
  root: string,
  grants: { install: boolean; network: boolean; scripts: boolean },
): Promise<BenchResult> {
  const started = Date.now();
  const label = [request.cmd, ...(request.args ?? [])].join(" ");
  const fallback = (blocked: string): BenchResult => ({
    ok: false,
    exitCode: null,
    stdout: "",
    stderr: blocked,
    ms: 0,
    command: label,
    cwd: root,
    blocked,
    evidence: {
      command: label,
      cwd: root,
      exitCode: null,
      ms: 0,
      ok: false,
      output: blocked,
      at: Date.now(),
    },
  });

  if (!configExtra.bench.enabled) return fallback("the test bench is disabled (BENCH_ENABLED=0)");
  const { plan, blocked } = planCommand(request, root, grants);
  if (!plan) return fallback(blocked ?? "command refused");

  const timeoutMs = Math.max(
    1000,
    Math.min(configExtra.bench.timeoutMs, Number(request.timeoutMs) || configExtra.bench.timeoutMs),
  );
  const net = plan.net && grants.network;

  return await new Promise<BenchResult>((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const ms = Date.now() - started;
      const ok = exitCode === 0 && !timedOut;
      const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
      resolvePromise({
        ok,
        exitCode,
        stdout: capText(stdout, configExtra.bench.maxOutput),
        stderr: capText(stderr, configExtra.bench.maxOutput),
        ms,
        command: label,
        cwd: plan.cwd,
        ...(timedOut ? { timedOut: true } : {}),
        evidence: {
          command: label,
          cwd: plan.cwd,
          exitCode,
          ms,
          ok,
          ...(timedOut ? { timedOut: true } : {}),
          output: capText(combined || "(no output)", 600),
          at: Date.now(),
        },
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(plan.exe, plan.argv, {
        cwd: plan.cwd,
        env: cleanEnv(net),
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      stderr = `spawn failed: ${(error as Error).message}`;
      finish(null);
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        }).on("error", () => undefined);
      }
      // Give the kill a moment, then settle even if close never fires.
      setTimeout(() => finish(null), 1500).unref?.();
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < configExtra.bench.maxOutput * 2) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < configExtra.bench.maxOutput * 2) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      stderr += `\nspawn failed: ${error.message}`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}
