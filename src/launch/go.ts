import type { Wired } from "../collect";
import type { Config } from "../config";
import type { Need, PullRequest, Snapshot } from "../types";
import { type Launch, linkSessions } from "./ledger";
import { type Plan, plan } from "./plan";

/** How `work go` was asked to find something. */
export type Selector = { by: "position"; n: number } | { by: "pr"; number: number } | { by: "key"; key: string };

/** "3" → position, "pr:8727" / "#8727" → PR number, anything else → ticket key. */
export function parseSelector(which: string): Selector {
  const pr = which.match(/^(?:#|pr:?)(\d+)$/i);
  if (pr) return { by: "pr", number: Number(pr[1]) };
  if (/^\d+$/.test(which)) return { by: "position", n: Number(which) };
  return { by: "key", key: which };
}

type Snap = Pick<Snapshot, "needs" | "items" | "reviewRequests" | "myPrs">;

/** A need for a PR that has none in the list (e.g. mine, waiting on reviewers). */
function needForPr(snap: Snap, pr: PullRequest, itemKey: string): Need {
  const existing = snap.needs.find((n) => n.links.pr === pr.url);
  if (existing) return existing;
  const item = snap.items.find((i) => i.key === itemKey);
  const status = snap.myPrs.find((m) => m.pr.url === pr.url)?.status ?? "open";
  return {
    kind: "waiting", priority: 99, itemKey, summary: pr.title,
    detail: `${pr.repo.split("/").at(-1)} #${pr.number} ${status}`,
    links: { pr: pr.url, ticket: item?.ticket?.url },
    target: { type: "url", url: pr.url },
  };
}

function prByNumber(snap: Snap, number: number): { pr: PullRequest; itemKey: string } | undefined {
  for (const item of snap.items) {
    const pr = item.prs.find((p) => p.number === number);
    if (pr) return { pr, itemKey: item.key };
  }
  const pr = snap.reviewRequests.find((p) => p.number === number);
  return pr ? { pr, itemKey: snap.needs.find((n) => n.links.pr === pr.url)?.itemKey ?? `#${number}` } : undefined;
}

/**
 * What `work go` points at: a position in the last list, a PR by number, or a ticket key.
 * A key with nothing in "needs you" falls back to my PRs, then my worktrees.
 */
export function findNeed(snap: Snap, which: string, all: boolean): Need | undefined {
  const sel = parseSelector(which);
  const listed = all ? snap.needs : snap.needs.filter((x) => x.kind !== "stale");
  if (sel.by === "position") {
    const atPosition = listed[sel.n - 1];
    if (atPosition || sel.n <= listed.length) return atPosition;
    // Bigger than the list: it can only be a PR number.
    const found = prByNumber(snap, sel.n);
    return found && needForPr(snap, found.pr, found.itemKey);
  }
  if (sel.by === "pr") {
    const found = prByNumber(snap, sel.number);
    return found && needForPr(snap, found.pr, found.itemKey);
  }
  const key = sel.key.toLowerCase();
  const need = snap.needs.find((x) => x.itemKey.toLowerCase() === key);
  if (need) return need;
  const item = snap.items.find((i) => i.key.toLowerCase() === key);
  if (!item) return undefined;
  if (item.prs[0]) return needForPr(snap, item.prs[0], item.key);
  const wt = item.worktrees[0];
  if (!wt) return undefined;
  return {
    kind: "stale", priority: 99, itemKey: item.key, summary: item.title, detail: `worktree ${wt.branch}`,
    links: { ticket: item.ticket?.url }, target: { type: "worktree", path: wt.path, name: item.key },
  };
}

/**
 * Plans `work go --session` against the sessions running right now. The saved list can
 * predate a session launched seconds ago, which would otherwise be launched twice.
 */
export async function planSession(input: {
  need: Need;
  snap: Snapshot;
  cfg: Pick<Config, "agent" | "checkout" | "playbooks" | "worktrees">;
  sessions: Wired<"sessions">;
  ledger: Launch[];
  cwd: string;
  forceNew: boolean;
}): Promise<Plan> {
  let live = input.snap.sessions;
  try {
    live = linkSessions(await input.sessions.adapter.collect(input.sessions.ctx), input.ledger);
  } catch {
    // fall back to the saved list
  }
  return plan({ need: input.need, snapshot: { ...input.snap, sessions: live }, cfg: input.cfg, ledger: input.ledger, cwd: input.cwd, forceNew: input.forceNew });
}
