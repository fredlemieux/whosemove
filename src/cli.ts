#!/usr/bin/env bun
import { openUrlCommand, run } from "./adapters/exec";
import { cachedSnapshot, snapshot, wire } from "./collect";
import { loadConfig } from "./config";
import { executeLaunch } from "./launch/execute";
import { readLedger } from "./launch/ledger";
import { plan } from "./launch/plan";
import { renderBoard, renderNext } from "./render";
import type { Need, Snapshot } from "./types";

const USAGE = `work - what needs you, across tickets, PRs and sessions

  work next [--all] [--refresh]   ranked list of things waiting on you
  work board [--refresh]          every work item by stage
  work go <n>                     jump to item n from the last \`work next\`
  work go <n> --session|-s        find or start an agent session for item n, with its playbook prompt
       [--dry-run] [--trust-pr]   show what it would do / launch even if the PR changes Claude config
  work status --json [--refresh]  the snapshot other tools read`;

async function goSession(need: Need, snap: Snapshot, flags: { dryRun: boolean; trustPr: boolean }) {
  const cfg = loadConfig();
  const sessions = wire("sessions", cfg.sessions);
  const p = plan({ need, snapshot: snap, cfg, ledger: readLedger(), cwd: process.cwd() });
  if (p.action === "launch") return executeLaunch(p, sessions, flags);
  console.log(`→ ${need.itemKey}: focusing its session (${p.why})`);
  if (flags.dryRun) return;
  if (sessions.adapter.focus) await sessions.adapter.focus(p.ref, sessions.ctx);
  else console.log(`  (this sessions adapter can't focus sessions; ref ${p.ref})`);
}

async function go(n: number, all: boolean, flags: { session: boolean; dryRun: boolean; trustPr: boolean }) {
  const snap = cachedSnapshot();
  if (!snap) throw new Error("No snapshot yet. Run `work next` first.");
  const needs = all ? snap.needs : snap.needs.filter((x) => x.kind !== "stale");
  const need: Need | undefined = needs[n - 1];
  if (!need) throw new Error(`No item ${n}.`);
  if (flags.session) return goSession(need, snap, flags);
  const t = need.target;
  const { adapter: sessions, ctx } = wire("sessions", loadConfig().sessions);
  console.log(`→ ${need.itemKey}: ${need.detail}`);
  if (t.type === "url") await run(openUrlCommand(t.url));
  else if (t.type === "workspace" && t.ref && sessions.focus) await sessions.focus(t.ref, ctx);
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
    case undefined:
      console.log(renderNext(await snapshot(loadConfig(), refresh), all));
      break;
    case "board":
      console.log(renderBoard(await snapshot(loadConfig(), refresh)));
      break;
    case "status":
      console.log(JSON.stringify(await snapshot(loadConfig(), refresh), null, 2));
      break;
    case "go":
      await go(Number(rest.find((a) => /^\d+$/.test(a))), all, {
        session: rest.includes("--session") || rest.includes("-s"),
        dryRun: rest.includes("--dry-run"),
        trustPr: rest.includes("--trust-pr"),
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
