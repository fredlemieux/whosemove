import type { PastSession } from "./adapters/types";
import type { PastSessionRef } from "./types";

/** At most this many past sessions per ticket, the newest. */
export const MAX_PAST_SESSIONS = 20;

/** What a ticket has that a past session can be matched on. */
export interface TicketWork {
  key: string;
  /** Its open PRs. */
  prs: { repo: string; number: number; branch: string }[];
  /** Its worktrees' branches here. */
  worktreeBranches: string[];
  /** Its live agents' session ids, already listed, so never listed again. */
  liveIds: string[];
}

export interface MatchOptions {
  /** The ticket key in a branch name, in its first group (config keyPattern). */
  keyPattern: RegExp;
  /** Branches that say nothing about the work: the repos' default branches. HEAD (a detached checkout) never counts. */
  defaultBranches: Iterable<string>;
}

const prId = (p: { repo: string; number: number }) => `${p.repo}#${p.number}`;

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Matches past sessions to tickets. A session is on a ticket when it linked one of the ticket's PRs, or ran on a
 * branch that is one of its PRs' or worktrees' branches, or names its key. Where it ran (its folder) is never enough:
 * a folder is used again for other work.
 *
 * A ticket's PRs are its open ones, and any PR a session linked while on a branch that names the ticket's key. So once
 * a PR merges and leaves the open list, the sessions that linked it still match, as long as one of them linked it from
 * a branch carrying the key. Nothing is stored: the same history and tickets always give the same matches.
 */
export function pastSessionMatcher(history: PastSession[], o: MatchOptions): (work: TicketWork) => PastSessionRef[] {
  const ignored = new Set(["HEAD", ...o.defaultBranches]);
  const usable = (b: string | undefined): b is string => !!b && !ignored.has(b);
  const keyOf = (b: string) => b.match(o.keyPattern)?.[1];

  const byBranch = new Map<string, PastSession[]>();
  const byKey = new Map<string, PastSession[]>();
  const byPr = new Map<string, PastSession[]>();
  /** The ticket key each PR was linked from, by the first session to link it from a branch naming one. */
  const prKeys = new Map<string, string[]>();
  const keyed = new Set<string>();
  const oldestFirst = [...history].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const s of oldestFirst) {
    const keys = new Set<string>();
    for (const b of s.branches.filter(usable)) {
      push(byBranch, b, s);
      const k = keyOf(b);
      if (k) keys.add(k);
    }
    for (const k of keys) push(byKey, k, s);
    for (const p of s.prs) {
      push(byPr, prId(p), s);
      const k = usable(p.branch) ? keyOf(p.branch) : undefined;
      if (!k || keyed.has(prId(p))) continue;
      keyed.add(prId(p));
      push(prKeys, k, prId(p));
    }
  }

  return (work) => {
    const prs = new Set([...work.prs.map(prId), ...(prKeys.get(work.key) ?? [])]);
    const branches = new Set([...work.prs.map((p) => p.branch), ...work.worktreeBranches].filter(usable));
    const onBranch = new Set([...(byKey.get(work.key) ?? []), ...[...branches].flatMap((b) => byBranch.get(b) ?? [])]);
    const linked = new Set([...prs].flatMap((id) => byPr.get(id) ?? []));
    // One per session id, the newest, leaving out the live ones: a session can be found in two folders.
    const newest = new Map<string, PastSession>();
    for (const s of [...onBranch, ...linked].sort((a, b) => b.endedAt.localeCompare(a.endedAt))) {
      if (!newest.has(s.sessionId)) newest.set(s.sessionId, s);
    }
    for (const id of work.liveIds) newest.delete(id);
    return [...newest.values()]
      .slice(0, MAX_PAST_SESSIONS)
      .map((s) => {
        const otherPrs = s.prs.filter((p) => !prs.has(prId(p))).length;
        const role = onBranch.has(s) || otherPrs === 0 ? "built" : "orchestrated";
        return { id: s.sessionId, role, startedAt: s.startedAt, endedAt: s.endedAt, otherPrs };
      });
  };
}
