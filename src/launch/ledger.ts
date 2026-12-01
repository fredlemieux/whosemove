import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { NeedKind, Session } from "../types";

export const LEDGER_PATH = process.env.WORK_LEDGER ?? join(homedir(), ".cache/work/launched.json");

/** A session that `work go --session` started, so it can be found again. */
export interface Launch {
  itemKey: string;
  kind: NeedKind;
  ref?: string;
  id?: string;
  workDir: string;
  launchDir: string;
  launchedAt: string;
}

const MAX_AGE_MS = 14 * 86_400_000;

export function readLedger(path = LEDGER_PATH): Launch[] {
  if (!existsSync(path)) return [];
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as Launch[];
  } catch {
    return [];
  }
}

/** Adds a launch and drops entries older than two weeks. */
export function recordLaunch(entry: Launch, path = LEDGER_PATH, now = Date.now()): void {
  const kept = readLedger(path).filter((l) => now - Date.parse(l.launchedAt) < MAX_AGE_MS);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify([...kept, entry], null, 2));
  renameSync(`${path}.tmp`, path);
}

/** Does this session belong to this launch? Sessions are identified by ref, id, or both. */
export function sameSession(launch: Pick<Launch, "ref" | "id">, s: Session): boolean {
  const handles = [launch.ref, launch.id].filter(Boolean);
  return handles.includes(s.workspaceRef) || (!!s.workspaceId && handles.includes(s.workspaceId));
}

/** Tags each session that `work` launched with the item it was launched for. */
export function linkSessions(sessions: Session[], ledger: Launch[]): Session[] {
  return sessions.map((s) => {
    const launch = [...ledger].reverse().find((l) => sameSession(l, s));
    return launch ? { ...s, itemKey: launch.itemKey } : s;
  });
}

/** The newest still-running session launched for this item and kind, if any. */
export function liveLaunch(ledger: Launch[], sessions: Session[], itemKey: string, kind: NeedKind): { launch: Launch; session: Session } | undefined {
  for (const launch of [...ledger].reverse()) {
    if (launch.itemKey !== itemKey || launch.kind !== kind) continue;
    const session = sessions.find((s) => sameSession(launch, s));
    if (session) return { launch, session };
  }
  return undefined;
}
