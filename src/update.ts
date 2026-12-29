import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { run } from "./adapters/exec";

/** The clone `work` runs from (symlinks are resolved by Bun). */
export const INSTALL_DIR = resolve(import.meta.dir, "..");
export const UPDATE_STATE_PATH = process.env.WORK_UPDATE_STATE ?? join(homedir(), ".cache/work/update.json");
export const CHECK_EVERY_MS = 24 * 3_600_000;

export interface UpdateState {
  checkedAt: string;
  /** Commits on the remote default branch that this clone doesn't have. */
  behind: number;
  error?: string;
}

const git = (dir: string, args: string[]) => run(["git", "-C", dir, ...args]);

// ---- pure decisions ---------------------------------------------------------

export function shouldCheck(state: UpdateState | null, now: number, disabled: boolean): boolean {
  if (disabled) return false;
  return !state || now - Date.parse(state.checkedAt) >= CHECK_EVERY_MS;
}

export function noticeLine(state: UpdateState | null, disabled: boolean): string | null {
  if (disabled || !state || state.error || state.behind <= 0) return null;
  return `⬆ update available (${state.behind} new commit${state.behind === 1 ? "" : "s"}): work update`;
}

/** What `work serve` tells you about versions. */
export type ServeUpdate = { kind: "restart" } | { kind: "update"; behind: number };

/**
 * A restart once the install has changed under the running server (it still serves the version it
 * started with), else an update when the remote is ahead. The restart is local, so it shows even with
 * update checks off.
 */
export function serveUpdate(state: UpdateState | null, startedHead: string, headNow: string, disabled: boolean): ServeUpdate | null {
  if (startedHead && headNow && startedHead !== headNow) return { kind: "restart" };
  if (disabled || !state || state.error || state.behind <= 0) return null;
  return { kind: "update", behind: state.behind };
}

/** One line for the terminal running `work serve`. */
export function serveUpdateLine(u: ServeUpdate): string {
  return u.kind === "restart"
    ? "⬆ work was updated: restart work serve to use the new version"
    : `⬆ update available (${u.behind} new commit${u.behind === 1 ? "" : "s"}): work update, then restart work serve`;
}

export interface CloneFacts {
  isRepo: boolean;
  branch: string;
  defaultBranch: string;
  /** Tracked files with uncommitted changes. */
  dirty: string[];
  /** Local commits the remote doesn't have. */
  ahead: number;
}

/** Why `work update` must not touch this clone, or null when it is safe. */
export function updateBlocker(f: CloneFacts): string | null {
  if (!f.isRepo) return "this install is not a git clone. Reinstall it with git clone (see the README).";
  if (f.branch !== f.defaultBranch) return `the install is on branch "${f.branch}", not "${f.defaultBranch}". Switch back, then run work update.`;
  if (f.dirty.length) return `the install has uncommitted changes:\n${f.dirty.map((d) => `    ${d}`).join("\n")}\n  Commit or discard them, then run work update.`;
  if (f.ahead > 0) return `the install has ${f.ahead} local commit${f.ahead === 1 ? "" : "s"} that ${f.ahead === 1 ? "is" : "are"} not on the remote. Push or drop ${f.ahead === 1 ? "it" : "them"}, then run work update.`;
  return null;
}

// ---- what's new ---------------------------------------------------------------

/** One thing a person would notice in a new version, and the PR that made it when its commit names one. */
export interface Change {
  text: string;
  pr?: number;
}

/** What a new version brings, from its commits: what's new, and what's fixed. */
export interface Changes {
  added: Change[];
  fixed: Change[];
}

/** `feat(web): the tools join the view switch (#18)` → type, text and PR. Any other kind of subject doesn't match. */
const NOTICEABLE = /^(feat|fix)(?:\([^)]*\))?!?:\s*(.+?)(?:\s*\(#(\d+)\))?$/;

/** Sorts commit subjects into what's new (feat) and what's fixed (fix). Chores, docs, refactors, tests and merges are left out. */
export function whatsNew(subjects: string[]): Changes {
  const changes: Changes = { added: [], fixed: [] };
  for (const subject of subjects) {
    const [, type, text, pr] = NOTICEABLE.exec(subject.trim()) ?? [];
    if (!type || !text) continue;
    (type === "feat" ? changes.added : changes.fixed).push({ text: text[0]!.toUpperCase() + text.slice(1), ...(pr && { pr: Number(pr) }) });
  }
  return changes;
}

/** The changes as `work update` prints them: a "New" group, then a "Fixed" group, each only when it has something. */
export function changeLines({ added, fixed }: Changes): string[] {
  const group = (title: string, changes: Change[]) => (changes.length ? [`${title}:`, ...changes.map((c) => `  - ${c.text}${c.pr ? ` (#${c.pr})` : ""}`)] : []);
  return [...group("New", added), ...group("Fixed", fixed)];
}

// ---- git --------------------------------------------------------------------

async function defaultBranch(dir: string): Promise<string> {
  try {
    return (await git(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).trim().replace(/^origin\//, "");
  } catch {
    return "main";
  }
}

export async function cloneFacts(dir: string): Promise<CloneFacts> {
  if (!existsSync(join(dir, ".git"))) return { isRepo: false, branch: "", defaultBranch: "", dirty: [], ahead: 0 };
  const def = await defaultBranch(dir);
  const branch = (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const dirty = (await git(dir, ["status", "--porcelain", "--untracked-files=no"])).split("\n").filter(Boolean).map((l) => l.slice(3));
  const ahead = Number((await git(dir, ["rev-list", "--count", `origin/${def}..HEAD`])).trim());
  return { isRepo: true, branch, defaultBranch: def, dirty, ahead };
}

/** The install's current commit, or "" when it can't be read. */
export async function headCommit(dir = INSTALL_DIR): Promise<string> {
  try {
    return (await git(dir, ["rev-parse", "HEAD"])).trim();
  } catch {
    return "";
  }
}

export async function behindCount(dir: string): Promise<number> {
  const def = await defaultBranch(dir);
  await git(dir, ["fetch", "--quiet", "origin"]);
  return Number((await git(dir, ["rev-list", "--count", `HEAD..origin/${def}`])).trim());
}

/** The subjects of the commits one version has over another, newest first; merges left out. */
export async function subjectsBetween(from: string, to: string, dir = INSTALL_DIR): Promise<string[]> {
  return (await git(dir, ["log", "--no-merges", "--format=%s", `${from}..${to}`])).split("\n").filter(Boolean);
}

// ---- state ------------------------------------------------------------------

export const SERVED_PATH = process.env.WORK_SERVED_VERSION ?? join(homedir(), ".cache/work/served-version.json");

/** The version `work serve` is serving, and the one it served before that. */
export interface Served {
  head: string;
  previous?: string;
}

/**
 * Notes the version a starting server serves, and resolves to it with the one served before: so a server knows what
 * changed however it was restarted. Starting the same version again changes nothing.
 */
export function noteServed(head: string, path = SERVED_PATH): Served {
  let last: Served | undefined;
  try {
    last = JSON.parse(readFileSync(path, "utf-8")) as Served;
  } catch {
    // never served before, or a note nobody can read
  }
  if (!head || last?.head === head) return last?.head === head ? last : { head };
  const served: Served = { head, ...(last?.head && { previous: last.head }) };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(served));
  return served;
}

/** What the dashboard shows once after a restart that changed the version; null when nothing a person would notice did. */
export async function servedChanges(served: Served, dir = INSTALL_DIR): Promise<({ version: string } & Changes) | null> {
  if (!served.previous) return null;
  try {
    const changes = whatsNew(await subjectsBetween(served.previous, served.head, dir));
    return changes.added.length || changes.fixed.length ? { version: served.head, ...changes } : null;
  } catch {
    return null; // the version before is no longer in the clone
  }
}

export function readUpdateState(path = UPDATE_STATE_PATH): UpdateState | null {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as UpdateState) : null;
  } catch {
    return null;
  }
}

export function writeUpdateState(s: UpdateState, path = UPDATE_STATE_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(s));
}

/** Fetches and records how far behind the install is. Never throws: offline just records the error. */
export async function checkForUpdate(dir = INSTALL_DIR, path = UPDATE_STATE_PATH, now = Date.now()): Promise<UpdateState> {
  let state: UpdateState;
  try {
    state = { checkedAt: new Date(now).toISOString(), behind: await behindCount(dir) };
  } catch (e) {
    state = { checkedAt: new Date(now).toISOString(), behind: 0, error: (e as Error).message.slice(0, 200) };
  }
  writeUpdateState(state, path);
  return state;
}

/** Starts a check that outlives this process, so `work next` never waits on the network. */
export function checkInBackground(cliPath: string): void {
  const child = spawn(process.execPath, [cliPath, "__update-check"], { detached: true, stdio: "ignore" });
  child.unref();
}

// ---- work update ------------------------------------------------------------

export interface UpdateResult {
  updated: boolean;
  commits: string[];
  /** What a person would notice among those commits. */
  changes: Changes;
  installedDeps: boolean;
}

export async function runUpdate(
  dir = INSTALL_DIR,
  opts: { install?: (dir: string) => Promise<void>; statePath?: string } = {},
): Promise<UpdateResult> {
  const blocker = updateBlocker(await cloneFacts(dir));
  if (blocker) throw new Error(`Not updating: ${blocker}`);
  const before = (await git(dir, ["rev-parse", "HEAD"])).trim();
  await git(dir, ["pull", "--quiet", "--ff-only"]);
  const after = (await git(dir, ["rev-parse", "HEAD"])).trim();
  writeUpdateState({ checkedAt: new Date().toISOString(), behind: 0 }, opts.statePath);
  if (before === after) return { updated: false, commits: [], changes: { added: [], fixed: [] }, installedDeps: false };
  const commits = (await git(dir, ["log", "--oneline", `${before}..${after}`])).split("\n").filter(Boolean);
  const depsChanged = (await git(dir, ["diff", "--name-only", before, after, "--", "package.json", "bun.lock"])).trim() !== "";
  if (depsChanged) await (opts.install ?? ((d) => run(["bun", "install"], { cwd: d }).then(() => {})))(dir);
  return { updated: true, commits, changes: whatsNew(await subjectsBetween(before, after, dir)), installedDeps: depsChanged };
}
