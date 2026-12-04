import { isAppUrl } from "./adapters/apps";
import { openLink } from "./adapters/browser";
import { cachedSnapshot, snapshot, wire } from "./collect";
import { loadConfig } from "./config";
import { executeLaunch } from "./launch/execute";
import { findNeed, parseSelector, planSession } from "./launch/go";
import { describeJump, jumpFor } from "./launch/jump";
import { readLedger } from "./launch/ledger";
import type { Need, Snapshot } from "./types";

export type GoFlags = { session: boolean; dryRun: boolean; trustPr: boolean; forceNew: boolean; json: boolean };

/** What `work go --json` prints: the item, the action, and whether it ran. */
export type GoResult = { ok: true; dryRun: boolean; itemKey: string; need: { kind: string; detail: string; priority: number } } & Record<string, unknown>;

const needSummary = (need: Need) => ({ kind: need.kind, detail: need.detail, priority: need.priority });

async function goSession(need: Need, snap: Snapshot, flags: GoFlags, log: (l: string) => void): Promise<Record<string, unknown>> {
  const cfg = loadConfig();
  const sessions = wire("sessions", cfg.sessions);
  const p = await planSession({ need, snap, cfg, sessions, ledger: readLedger(), cwd: process.cwd(), forceNew: flags.forceNew });
  if (p.action === "launch") return { ...(await executeLaunch(p, sessions, { ...flags, log, requireAdapter: flags.json })) };
  if (p.action === "open-app") {
    log(`→ ${need.itemKey}: opening its agent in ${p.app} (${p.why})`);
    if (!isAppUrl(p.url)) throw new Error(`won't open that ${p.app} link`);
    if (!flags.dryRun) await openLink(p.url);
    return p;
  }
  log(`→ ${need.itemKey}: focusing its session (${p.why})`);
  const focus = { action: "focus-session", ref: p.ref, ...(p.surface ? { surface: p.surface } : {}), why: p.why };
  if (flags.dryRun) return focus;
  if (sessions.adapter.focus) await sessions.adapter.focus(p.ref, sessions.ctx, p.surface);
  else {
    log(`  (this sessions adapter can't focus sessions; ref ${p.ref})`);
    return { action: "none", reason: "this sessions adapter can't focus sessions", ref: p.ref };
  }
  return focus;
}

/**
 * `work go`: find the need for `which` and act on it. Shared by the CLI and `work serve`.
 * `snap` skips collection (the server already holds a fresh one).
 */
export async function runGo(which: string | undefined, all: boolean, flags: GoFlags, snapIn?: Snapshot): Promise<GoResult> {
  const log = flags.json ? () => {} : (l: string) => console.log(l);
  if (!which) throw new Error("Which item? Use `work go <n>` (a number from `work next`), `work go <KEY>` (e.g. ABC-123) or `work go pr:<number>`.");
  const sel = parseSelector(which);
  // A position refers to the list you last saw; a key or PR is resolved against a fresh list.
  const snap = snapIn ?? (sel.by === "position" ? cachedSnapshot() : await snapshot(loadConfig(), false));
  if (!snap) throw new Error("No snapshot yet. Run `work next` first.");
  const need = findNeed(snap, which, all);
  if (!need) {
    throw new Error(
      sel.by === "position" ? `No item ${which} in the last \`work next\`, and no open PR #${which} of yours or for your review.`
      : sel.by === "pr" ? `PR #${sel.number} isn't one of your open PRs or review requests.`
      : `Nothing needs you for "${which}", and it has no open PR or worktree of yours.`,
    );
  }
  const base = { ok: true as const, dryRun: flags.dryRun, itemKey: need.itemKey, need: needSummary(need) };
  if (flags.session) return { ...base, ...(await goSession(need, snap, flags, log)) };

  const { adapter: sessions, ctx } = wire("sessions", loadConfig().sessions);
  const j = jumpFor(need, { focus: !!sessions.focus, open: !!sessions.open });
  log(`→ ${need.itemKey}: ${need.detail}`);
  let note: string | undefined;
  if (flags.dryRun) log(describeJump(j));
  else if (j.action === "open-url") note = (await openLink(j.url)).note;
  else if (j.action === "focus-session") await sessions.focus!(j.ref, ctx, j.surface);
  else if (j.action === "open-worktree") await sessions.open!(j.path, j.name, ctx);
  else log(describeJump(j));
  if (note) log(note);
  return { ...base, ...j, ...(note && { note }) };
}
