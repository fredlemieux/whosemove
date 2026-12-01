#!/usr/bin/env bun
import { openUrlCommand, run } from "./adapters/exec";
import { cachedSnapshot, snapshot, wire } from "./collect";
import { loadConfig } from "./config";
import { executeLaunch } from "./launch/execute";
import { findNeed, parseSelector, planSession } from "./launch/go";
import { describeJump, jumpFor } from "./launch/jump";
import { readLedger } from "./launch/ledger";
import { renderBoard, renderNext } from "./render";
import type { Need, Snapshot } from "./types";
import { checkForUpdate, checkInBackground, noticeLine, readUpdateState, runUpdate, shouldCheck, writeUpdateState } from "./update";

const USAGE = `work - what needs you, across tickets, PRs and sessions

  work next [--all] [--refresh]   ranked list of things waiting on you
  work board [--refresh]          every work item by stage
  work go <n|KEY|pr:N>            jump to item n from the last \`work next\`, a ticket key, or a PR number
  work go <...> --session|-s      find or start an agent session for item n, with its playbook prompt
       [--dry-run]                show what go would do, without doing it
       [--json]                   print the result as JSON (for GUIs and scripts)
       [--trust-pr]               launch even if the PR changes Claude config
       [--new]                    start a fresh session even if one is running for this item
  work status --json [--refresh]  the snapshot other tools read
  work update                     update this install to the latest version`;

const updateCheckOff = (cfg: { updateCheck: boolean }) => !cfg.updateCheck || !!process.env.WORK_NO_UPDATE_CHECK;

/** A dim "update available" line, and a background check at most once a day. Never blocks. */
function updateNotice(cfg: { updateCheck: boolean }): string {
  const off = updateCheckOff(cfg);
  const state = readUpdateState();
  if (shouldCheck(state, Date.now(), off)) {
    try {
      // Claim today's check first, so back-to-back runs don't each start a fetch.
      writeUpdateState({ behind: state?.behind ?? 0, checkedAt: new Date().toISOString() });
      checkInBackground(import.meta.path);
    } catch {
      // a failed background check must never break the command
    }
  }
  const line = noticeLine(state, off);
  return line ? `\n${process.stdout.isTTY ? `\x1b[2m  ${line}\x1b[0m` : `  ${line}`}` : "";
}

async function update() {
  const r = await runUpdate();
  if (!r.updated) return console.log("work is up to date.");
  console.log(`Updated work (${r.commits.length} new commit${r.commits.length === 1 ? "" : "s"}${r.installedDeps ? ", dependencies reinstalled" : ""}):`);
  for (const c of r.commits) console.log(`  ${c}`);
}

type GoFlags = { session: boolean; dryRun: boolean; trustPr: boolean; forceNew: boolean; json: boolean };

/** What `work go --json` prints: the item, the action, and whether it ran. */
type GoResult = { ok: true; dryRun: boolean; itemKey: string; need: { kind: string; detail: string; priority: number } } & Record<string, unknown>;

const needSummary = (need: Need) => ({ kind: need.kind, detail: need.detail, priority: need.priority });

async function goSession(need: Need, snap: Snapshot, flags: GoFlags, log: (l: string) => void): Promise<Record<string, unknown>> {
  const cfg = loadConfig();
  const sessions = wire("sessions", cfg.sessions);
  const p = await planSession({ need, snap, cfg, sessions, ledger: readLedger(), cwd: process.cwd(), forceNew: flags.forceNew });
  if (p.action === "launch") return { ...(await executeLaunch(p, sessions, { ...flags, log, requireAdapter: flags.json })) };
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

async function go(which: string | undefined, all: boolean, flags: GoFlags): Promise<GoResult> {
  const log = flags.json ? () => {} : (l: string) => console.log(l);
  if (!which) throw new Error("Which item? Use `work go <n>` (a number from `work next`), `work go <KEY>` (e.g. ABC-123) or `work go pr:<number>`.");
  const sel = parseSelector(which);
  // A position refers to the list you last saw; a key or PR is resolved against a fresh list.
  const snap = sel.by === "position" ? cachedSnapshot() : await snapshot(loadConfig(), false);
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
  if (flags.dryRun) log(describeJump(j));
  else if (j.action === "open-url") await run(openUrlCommand(j.url));
  else if (j.action === "focus-session") await sessions.focus!(j.ref, ctx, j.surface);
  else if (j.action === "open-worktree") await sessions.open!(j.path, j.name, ctx);
  else log(describeJump(j));
  return { ...base, ...j };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const refresh = rest.includes("--refresh");
  const all = rest.includes("--all");
  switch (cmd) {
    case "next":
    case undefined: {
      const cfg = loadConfig();
      console.log(renderNext(await snapshot(cfg, refresh), all) + updateNotice(cfg));
      break;
    }
    case "board": {
      const cfg = loadConfig();
      console.log(renderBoard(await snapshot(cfg, refresh)) + updateNotice(cfg));
      break;
    }
    case "update":
      await update();
      break;
    case "__update-check":
      await checkForUpdate();
      break;
    case "status":
      console.log(JSON.stringify(await snapshot(loadConfig(), refresh), null, 2));
      break;
    case "go":
    {
      const json = rest.includes("--json");
      try {
        const r = await go(rest.find((a) => !a.startsWith("-")), all, {
          session: rest.includes("--session") || rest.includes("-s"),
          dryRun: rest.includes("--dry-run"),
          trustPr: rest.includes("--trust-pr"),
          forceNew: rest.includes("--new"),
          json,
        });
        if (json) console.log(JSON.stringify(r, null, 2));
      } catch (e) {
        if (!json) throw e;
        console.log(JSON.stringify({ ok: false, error: (e as Error).message }, null, 2));
        process.exitCode = 1;
      }
      break;
    }
    default:
      console.log(USAGE);
  }
}

main().catch((e) => {
  console.error(`work: ${(e as Error).message}`);
  process.exit(1);
});
