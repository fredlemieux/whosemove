import type { Wired } from "../collect";
import type { Config } from "../config";
import type { Need, Snapshot } from "../types";
import { type Launch, linkSessions } from "./ledger";
import { type Plan, plan } from "./plan";

/** Item n from the last list, or the most urgent need for a key (case-insensitive). */
export function findNeed(snap: Pick<Snapshot, "needs">, which: string, all: boolean): Need | undefined {
  const needs = all ? snap.needs : snap.needs.filter((x) => x.kind !== "stale");
  if (/^\d+$/.test(which)) return needs[Number(which) - 1];
  return snap.needs.find((x) => x.itemKey.toLowerCase() === which.toLowerCase());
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
