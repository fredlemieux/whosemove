// Stopping and restarting a `work serve` that has no terminal to press Ctrl+C in: each server notes itself in a
// file named after its port, and a restart hands the port to a detached copy of itself.
import { spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SERVE_DIR = process.env.WORK_SERVE_DIR ?? join(homedir(), ".cache/work");
/** Where a server restarted from the dashboard writes what it would have printed to its terminal. */
export const LOG_PATH = join(SERVE_DIR, "serve.log");
/** Set for a replacement to the process it replaces, so it waits for that one to let go of the port. */
export const REPLACES_ENV = "WORK_SERVE_REPLACES";

/** A running server, as its own note says: its process, when that process started, and where it answers on this computer. */
export interface Running {
  pid: number;
  url: string;
  /** Tells this server from a later process given the same number. */
  started: string;
}

/** When a process started, as `ps` words it; "" for no such process. */
export const startOf = (pid: number): string => Bun.spawnSync(["ps", "-p", String(pid), "-o", "lstart="]).stdout.toString().trim();

export const notePath = (port: number, dir = SERVE_DIR) => join(dir, `serve-${port}.json`);

/** Whether a process is running (one we may not signal is still running). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function noteRunning(port: number, server: { pid: number; url: string; started?: string }, dir = SERVE_DIR): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(notePath(port, dir), JSON.stringify({ started: startOf(server.pid), ...server }), { mode: 0o600 });
}

/** The server noted on this port, when its process is still running. */
export function running(port: number, dir = SERVE_DIR, isAlive = alive): Running | undefined {
  try {
    const noted = JSON.parse(readFileSync(notePath(port, dir), "utf-8")) as Partial<Running>;
    if (typeof noted.pid !== "number" || typeof noted.url !== "string" || typeof noted.started !== "string" || !isAlive(noted.pid)) return undefined;
    return { pid: noted.pid, url: noted.url, started: noted.started };
  } catch {
    return undefined;
  }
}

/** Takes a server's note away as it stops, unless a replacement has already written its own. */
export function forget(port: number, pid: number, dir = SERVE_DIR): void {
  try {
    if (JSON.parse(readFileSync(notePath(port, dir), "utf-8")).pid === pid) rmSync(notePath(port, dir));
  } catch {
    // no note, or one nobody can read: nothing to take away
  }
}

/** Resolves to whether the process went within the time allowed. */
export async function gone(pid: number, { timeoutMs = 10_000, everyMs = 50, isAlive = alive } = {}): Promise<boolean> {
  for (let waited = 0; isAlive(pid); waited += everyMs) {
    if (waited >= timeoutMs) return false;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return true;
}

/** What starts this server again exactly as it was started: the same program and arguments. */
export const sameCommand = (argv = process.argv, execPath = process.execPath): string[] => [execPath, ...argv.slice(1)];

/**
 * Starts a copy of this server that outlives it and its terminal, writing to the log. The copy waits for this
 * process to go before it takes the port. Returns the copy's process id, and throws when none started.
 */
export function startReplacement({ command = sameCommand(), logPath = LOG_PATH, replaces = process.pid, env = process.env } = {}): number {
  mkdirSync(dirname(logPath), { recursive: true });
  const log = openSync(logPath, "a", 0o600);
  chmodSync(logPath, 0o600); // it will hold the pairing link, and may have been made before this was the rule
  const [program, ...args] = command;
  const child = spawn(program!, args, { detached: true, stdio: ["ignore", log, log], env: { ...env, [REPLACES_ENV]: String(replaces) } });
  child.on("error", () => {}); // a program that can't be started says so here as well as by having no pid
  closeSync(log);
  if (!child.pid) throw new Error(`couldn't start ${program} again`);
  child.unref();
  return child.pid;
}

/**
 * In a replacement, waits for the server it replaces to go, and resolves to true. A server started by hand waits for
 * nothing. Either way what the server itself starts is never told it is a replacement.
 */
export async function predecessorGone(env: Record<string, string | undefined> = process.env, wait = gone): Promise<boolean> {
  const pid = Number(env[REPLACES_ENV]);
  delete env[REPLACES_ENV];
  if (!pid) return false;
  if (!(await wait(pid))) throw new Error(`the server being replaced (pid ${pid}) is still running`);
  return true;
}

/** How stopping or restarting a server went: the process now gone or now serving, or why not. */
export type Outcome = { ok: true; pid: number } | { ok: false; reason: string };

/** The server noted on this port, or why there is none to act on: a note can outlive its server, and its process number be given to something else. */
function notedServer(port: number, dir: string, isAlive: typeof alive, started: typeof startOf): Running | { reason: string } {
  const noted = running(port, dir, isAlive);
  if (!noted) return { reason: existsSync(notePath(port, dir)) ? `the work serve noted on port ${port} is no longer running` : `no work serve is noted on port ${port}` };
  // A start time that can't be read proves nothing, so it counts as a different process.
  if (!noted.started || started(noted.pid) !== noted.started) return { reason: `process ${noted.pid} isn't that work serve any more: leaving it alone` };
  return noted;
}

/** Stops the server noted on this port, and waits for it to go. Only ever signals the process that wrote the note. */
export async function stopServer(port: number, { dir = SERVE_DIR, isAlive = alive, started = startOf, signal = (pid: number) => void process.kill(pid, "SIGTERM"), wait = gone } = {}): Promise<Outcome> {
  const noted = notedServer(port, dir, isAlive, started);
  if ("reason" in noted) return { ok: false, reason: noted.reason };
  signal(noted.pid);
  if (!(await wait(noted.pid, { isAlive }))) return { ok: false, reason: `work serve (pid ${noted.pid}) was asked to stop and is still running` };
  forget(port, noted.pid, dir);
  return { ok: true, pid: noted.pid };
}

/** Asks the server noted on this port to restart itself, and waits for its replacement to answer. */
export async function restartServer(port: number, token: string, { dir = SERVE_DIR, isAlive = alive, started = startOf, post = fetch, timeoutMs = 60_000, everyMs = 200 } = {}): Promise<Outcome> {
  const before = notedServer(port, dir, isAlive, started);
  if ("reason" in before) return { ok: false, reason: before.reason };
  const res = await post(`${before.url}/api/restart`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => undefined);
  if (!res?.ok) return { ok: false, reason: res ? `the server wouldn't restart (HTTP ${res.status})` : `couldn't reach the server at ${before.url}` };
  for (let waited = 0; waited < timeoutMs; waited += everyMs) {
    const now = running(port, dir, isAlive);
    if (now && now.pid !== before.pid) return { ok: true, pid: now.pid };
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return { ok: false, reason: `the replacement hasn't answered yet: see ${LOG_PATH}` };
}
