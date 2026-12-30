#!/usr/bin/env bun
import { runGo } from "./actions";
import { restartServer, stopServer } from "./serve/lifecycle";
import { loadOrCreateToken, serve } from "./serve/server";
import { EVERYTHING, snapshot } from "./collect";
import { type Config, loadConfig } from "./config";
import { findFocus, focusRules, focusView } from "./focus";
import { renderBoard, renderNext } from "./render";
import type { Snapshot } from "./types";
import { checkForUpdate, checkInBackground, noticeLine, readUpdateState, runUpdate, changeLines, shouldCheck, writeUpdateState } from "./update";

const USAGE = `work - what needs you, across tickets, PRs and sessions

  work next [--all] [--refresh]   ranked list of things waiting on you
  work board [--refresh]          every work item by stage
       [--focus F]                next, board, status: only what focus F (config "focus") claims
  work go <n|KEY|pr:N>            jump to item n from the last \`work next\`, a ticket key, or a PR number
  work go <...> --session|-s      find or start an agent session for item n, with its playbook prompt
       [--dry-run]                show what go would do, without doing it
       [--json]                   print the result as JSON (for GUIs and scripts)
       [--trust-pr]               launch even if the PR changes Claude config
       [--new]                    start a fresh session even if one is running for this item
  work status --json [--refresh]  the snapshot other tools read
  work serve [--host H] [--port P] live dashboard for a tablet: tap to go, answer waiting agents
       [--focus F]                the focus a page opens on until it picks one
  work serve stop [--port P]      stop a running work serve, whether or not its terminal is still open
  work serve restart [--port P]   restart one in place: same arguments, port and pairing
                                  --host tailscale-https: your tailnet over HTTPS (recommended)
                                  first time: see "Set up a tablet" in the README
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
  console.log(`Updated work (${r.commits.length} new commit${r.commits.length === 1 ? "" : "s"}${r.installedDeps ? ", dependencies reinstalled" : ""}).`);
  for (const line of changeLines(r.changes)) console.log(line);
}

/** The value typed after a flag, e.g. 7781 for --port 7781. */
const flagValue = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/** The config, with the focus --focus names checked before anything slow reads: a misspelt focus is an error naming those it has. */
function configFor(focus: string | undefined): Config {
  const cfg = loadConfig();
  if (focus !== undefined) findFocus(cfg.focus, focus);
  return cfg;
}

/** The snapshot as --focus shows it, or whole without it. A focus the config doesn't have is an error naming those it has. */
function focused(cfg: Config, snap: Snapshot, focus: string | undefined): Snapshot {
  return focus === undefined ? snap : focusView(snap, focusRules(cfg), focus);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const refresh = rest.includes("--refresh");
  const all = rest.includes("--all");
  const focus = flagValue(rest, "--focus");
  if (rest.includes("--focus") && (!focus || focus.startsWith("-"))) throw new Error("--focus takes a focus's name");
  switch (cmd) {
    case "next":
    case undefined: {
      const cfg = configFor(focus);
      const snap = await snapshot(cfg, refresh);
      // Numbered as the whole list is, so `work go <n>` goes to the item shown.
      console.log(renderNext(focused(cfg, snap, focus), all, focus === undefined ? undefined : { name: focus, whole: snap }) + updateNotice(cfg));
      break;
    }
    case "board": {
      const cfg = configFor(focus);
      console.log(renderBoard(focused(cfg, await snapshot(cfg, refresh), focus)) + updateNotice(cfg));
      break;
    }
    case "update":
      await update();
      break;
    case "serve": {
      const flag = (name: string) => flagValue(rest, name);
      const port = flag("--port");
      if (port !== undefined && !Number.isInteger(Number(port))) throw new Error(`--port takes a number, not "${port}"`);
      // The word that isn't a flag or a flag's value, wherever it was typed: `work serve --port 7781 stop` stops too.
      const what = rest.find((a, i) => !a.startsWith("-") && !["--host", "--port", "--focus"].includes(rest[i - 1] ?? ""));
      if (what === "stop" || what === "restart") {
        const on = port ? Number(port) : loadConfig().serve.port;
        const r = what === "stop" ? await stopServer(on) : await restartServer(on, loadOrCreateToken());
        if (!r.ok) throw new Error(r.reason);
        console.log(`${what === "stop" ? "Stopped" : "Restarted"} work serve (pid ${r.pid}).`);
        break;
      }
      if (what !== undefined) throw new Error(`work serve ${what}: no such command. Try work serve, work serve stop or work serve restart.`);
      const cfg = configFor(focus);
      await serve(cfg, { host: flag("--host"), port: port ? Number(port) : undefined, focus });
      break;
    }
    case "__update-check":
      await checkForUpdate();
      break;
    case "status": {
      // The agents' view, so unlike next and board it reads the factories too.
      const cfg = configFor(focus);
      console.log(JSON.stringify(focused(cfg, await snapshot(cfg, refresh, EVERYTHING), focus), null, 2));
      break;
    }
    case "go":
    {
      const json = rest.includes("--json");
      try {
        const r = await runGo(rest.find((a) => !a.startsWith("-")), all, {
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
