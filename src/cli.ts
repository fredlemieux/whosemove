#!/usr/bin/env bun
import { openUrlCommand, run } from "./adapters/exec";
import { cachedSnapshot, snapshot, wire } from "./collect";
import { loadConfig } from "./config";
import { executeLaunch } from "./launch/execute";
import { findNeed, parseSelector, planSession } from "./launch/go";
import { readLedger } from "./launch/ledger";
import { renderBoard, renderNext } from "./render";
import type { Need, Snapshot } from "./types";
import { checkForUpdate, checkInBackground, noticeLine, readUpdateState, runUpdate, shouldCheck, writeUpdateState } from "./update";

const USAGE = `work - what needs you, across tickets, PRs and sessions

  work next [--all] [--refresh]   ranked list of things waiting on you
  work board [--refresh]          every work item by stage
  work go <n|KEY|pr:N>            jump to item n from the last \`work next\`, a ticket key, or a PR number
  work go <...> --session|-s      find or start an agent session for item n, with its playbook prompt
       [--dry-run] [--trust-pr]   show what it would do / launch even if the PR changes Claude config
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

async function goSession(need: Need, snap: Snapshot, flags: { dryRun: boolean; trustPr: boolean; forceNew: boolean }) {
  const cfg = loadConfig();
  const sessions = wire("sessions", cfg.sessions);
  const p = await planSession({ need, snap, cfg, sessions, ledger: readLedger(), cwd: process.cwd(), forceNew: flags.forceNew });
  if (p.action === "launch") return executeLaunch(p, sessions, flags);
  console.log(`→ ${need.itemKey}: focusing its session (${p.why})`);
  if (flags.dryRun) return;
  if (sessions.adapter.focus) await sessions.adapter.focus(p.ref, sessions.ctx, p.surface);
  else console.log(`  (this sessions adapter can't focus sessions; ref ${p.ref})`);
}

async function go(which: string | undefined, all: boolean, flags: { session: boolean; dryRun: boolean; trustPr: boolean; forceNew: boolean }) {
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
  if (flags.session) return goSession(need, snap, flags);
  const t = need.target;
  const { adapter: sessions, ctx } = wire("sessions", loadConfig().sessions);
  console.log(`→ ${need.itemKey}: ${need.detail}`);
  if (t.type === "url") await run(openUrlCommand(t.url));
  else if (t.type === "workspace" && t.ref && sessions.focus) await sessions.focus(t.ref, ctx, t.surface);
  else if (t.type === "worktree" && sessions.open) await sessions.open(t.path, t.name, ctx);
  else {
    const dir = t.type === "worktree" ? t.path : t.cwd;
    console.log(dir ? `  cd ${dir}` : "  (this sessions adapter can't jump to a session)");
  }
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
      await go(rest.find((a) => !a.startsWith("-")), all, {
        session: rest.includes("--session") || rest.includes("-s"),
        dryRun: rest.includes("--dry-run"),
        trustPr: rest.includes("--trust-pr"),
        forceNew: rest.includes("--new"),
      });
      break;
    default:
      console.log(USAGE);
  }
}

main().catch((e) => {
  console.error(`work: ${(e as Error).message}`);
  process.exit(1);
});
