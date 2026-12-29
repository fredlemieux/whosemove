// Stopping and restarting a `work serve` that has no terminal to press Ctrl+C in: each server notes itself in a
// file named after its port, and a restart hands the port to a detached copy of itself.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SERVE_DIR = process.env.WORK_SERVE_DIR ?? join(homedir(), ".cache/work");
/** Where a server restarted from the dashboard writes what it would have printed to its terminal. */
export const LOG_PATH = join(SERVE_DIR, "serve.log");
/** Set for a replacement to the process it replaces, so it waits for that one to let go of the port. */
export const REPLACES_ENV = "WORK_SERVE_REPLACES";

/** A running server, as its own note says: its process, and where it answers on this computer. */
export interface Running {
  pid: number;
  url: string;
}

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

export function noteRunning(port: number, running: Running, dir = SERVE_DIR): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(notePath(port, dir), JSON.stringify(running), { mode: 0o600 });
}

/** The server noted on this port, when its process is still running. */
export function running(port: number, dir = SERVE_DIR, isAlive = alive): Running | undefined {
  try {
    const noted = JSON.parse(readFileSync(notePath(port, dir), "utf-8")) as Partial<Running>;
    if (typeof noted.pid !== "number" || typeof noted.url !== "string" || !isAlive(noted.pid)) return undefined;
    return { pid: noted.pid, url: noted.url };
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
 * process to go before it takes the port. Returns the copy's process id.
 */
export function startReplacement({ command = sameCommand(), logPath = LOG_PATH, replaces = process.pid, env = process.env } = {}): number {
  mkdirSync(dirname(logPath), { recursive: true });
  const log = openSync(logPath, "a");
  const [program, ...args] = command;
  const child = spawn(program!, args, { detached: true, stdio: ["ignore", log, log], env: { ...env, [REPLACES_ENV]: String(replaces) } });
  child.unref();
  return child.pid!;
}

/** Waits, in a replacement, for the server it replaces to go. A server started by hand waits for nothing. */
export async function predecessorGone(env = process.env, wait = gone): Promise<void> {
  const pid = Number(env[REPLACES_ENV]);
  if (!pid) return;
  if (!(await wait(pid))) throw new Error(`the server being replaced (pid ${pid}) is still running`);
}

const commandOf = (pid: number) => Bun.spawnSync(["ps", "-p", String(pid), "-o", "command="]).stdout.toString();

export type Stopped = { ok: true; pid: number } | { ok: false; reason: string };

/** Stops the server noted on this port, and waits for it to go. Only ever signals a process that is a `work serve`. */
export async function stopServer(port: number, { dir = SERVE_DIR, isAlive = alive, command = commandOf, signal = (pid: number) => void process.kill(pid, "SIGTERM"), wait = gone } = {}): Promise<Stopped> {
  const noted = running(port, dir, isAlive);
  if (!noted) return { ok: false, reason: existsSync(notePath(port, dir)) ? `the work serve noted on port ${port} is no longer running` : `no work serve is noted on port ${port}` };
  // A note left by a server that was killed outright could name a process that has since taken its number.
  if (!/\bserve\b/.test(command(noted.pid))) return { ok: false, reason: `process ${noted.pid} isn't a work serve any more: leaving it alone` };
  signal(noted.pid);
  if (!(await wait(noted.pid, { isAlive }))) return { ok: false, reason: `work serve (pid ${noted.pid}) was asked to stop and is still running` };
  forget(port, noted.pid, dir);
  return { ok: true, pid: noted.pid };
}

export type Restarted = { ok: true; pid: number } | { ok: false; reason: string };

/** Asks the server noted on this port to restart itself, and waits for its replacement to answer. */
export async function restartServer(port: number, token: string, { dir = SERVE_DIR, isAlive = alive, post = fetch, timeoutMs = 60_000, everyMs = 200 } = {}): Promise<Restarted> {
  const before = running(port, dir, isAlive);
  if (!before) return { ok: false, reason: `no work serve is noted on port ${port}` };
  const res = await post(`${before.url}/api/restart`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => undefined);
  if (!res?.ok) return { ok: false, reason: res ? `the server wouldn't restart (HTTP ${res.status})` : `couldn't reach the server at ${before.url}` };
  for (let waited = 0; waited < timeoutMs; waited += everyMs) {
    const now = running(port, dir, isAlive);
    if (now && now.pid !== before.pid) return { ok: true, pid: now.pid };
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return { ok: false, reason: `the replacement hasn't answered yet: see ${LOG_PATH}` };
}
