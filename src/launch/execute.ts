import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { run, sh } from "../adapters/exec";
import type { Wired } from "../collect";
import { recordLaunch } from "./ledger";
import { type Checkout, claudeConfigFiles, type Plan, render } from "./plan";

type LaunchPlan = Extract<Plan, { action: "launch" }>;
type Log = (line: string) => void;

/** What a launch did, or would do with --dry-run. */
export interface LaunchResult {
  action: "launch-session";
  itemKey: string;
  kind: string;
  /** null on a dry run with checkout.run, which only reports the directory when it runs. */
  workDir: string | null;
  launchDir: string;
  prompt: string;
  command: string;
  /** "adapter": opened through the sessions adapter; "terminal": ran in this terminal. */
  via: "adapter" | "terminal";
  /** The new session's ref, when the adapter reported one. */
  ref?: string;
}

const git = (dir: string, args: string[]) => run(["git", "-C", dir, ...args]);

function describe(p: LaunchPlan): string[] {
  const work = p.workDir ?? "(printed by checkout.run)";
  const lines = [
    `  kind:        ${p.kind}`,
    `  work dir:    ${work}`,
    `  starts in:   ${p.launchDir ?? work}`,
  ];
  const c = p.checkout;
  if (c?.type === "worktree") {
    lines.push(`  checkout:    git -C ${c.repoDir} ${c.fetch.join(" ")}`, `               git -C ${c.repoDir} ${c.add.join(" ")}`);
    if (c.addExisting) lines.push(`               (if ${p.vars.branch} exists locally: git ${c.addExisting.join(" ")})`);
  } else if (c?.type === "command") {
    lines.push(`  checkout:    ${c.line}`);
  } else {
    lines.push("  checkout:    none (uses the directory as it is)");
  }
  if (p.checkConfig) lines.push("  safety:      checks the PR for .claude/, CLAUDE.md and .mcp.json changes before starting");
  return lines;
}

async function doCheckout(c: Checkout, p: LaunchPlan, log: Log): Promise<string> {
  if (c.type === "command") {
    const out = (await sh(c.line)).trim().split("\n").at(-1)?.trim() ?? "";
    if (!out || !existsSync(out)) throw new Error(`checkout.run must print an existing directory; got "${out}"`);
    return out;
  }
  if (existsSync(c.path)) {
    if (c.detached) return refreshReview(c, log);
    log(`  reusing ${c.path}`);
    return c.path;
  }
  await git(c.repoDir, c.fetch);
  const branchExists = c.addExisting && (await git(c.repoDir, ["branch", "--list", p.vars.branch!])).trim() !== "";
  await git(c.repoDir, branchExists ? c.addExisting! : c.add);
  log(`  checked out ${c.path}`);
  return c.path;
}

/**
 * A review folder from an earlier run holds the PR as it was then: move it to the PR's latest commit, so
 * the agent reviews what's there now. Refuses a folder that isn't a clean detached checkout, since that's
 * someone's work, not an old review.
 */
async function refreshReview(c: Extract<Checkout, { type: "worktree" }>, log: Log): Promise<string> {
  const branch = (await git(c.path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  if (branch !== "HEAD") throw new Error(`${c.path} already exists on branch "${branch}", so it isn't an old review checkout. Move it, or put {number} in checkout.path.`);
  const dirty = (await git(c.path, ["status", "--porcelain", "--untracked-files=no"])).trim();
  if (dirty) throw new Error(`${c.path} (an earlier review of this PR) has uncommitted changes. Commit, stash or discard them, then try again.`);
  await git(c.path, c.fetch);
  await git(c.path, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  log(`  updated ${c.path} to the PR's latest commit`);
  return c.path;
}

/** Claude config the PR changes compared with the default branch. Throws if it can't tell. */
export async function prConfigChanges(workDir: string): Promise<string[]> {
  let base = "origin/main";
  try {
    base = (await git(workDir, ["rev-parse", "--abbrev-ref", "origin/HEAD"])).trim() || base;
  } catch {
    // origin/HEAD not set: fall back to origin/main
  }
  const mergeBase = (await git(workDir, ["merge-base", "HEAD", base])).trim();
  return claudeConfigFiles((await git(workDir, ["diff", "--name-only", mergeBase, "HEAD"])).split("\n").filter(Boolean));
}

export async function executeLaunch(
  p: LaunchPlan,
  sessions: Wired<"sessions">,
  opts: { dryRun: boolean; trustPr: boolean; ledgerPath?: string; log?: Log; requireAdapter?: boolean },
): Promise<LaunchResult> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const via = sessions.adapter.open ? "adapter" : "terminal";
  if (via === "terminal" && opts.requireAdapter) {
    throw new Error("This sessions adapter can't open sessions, so the agent would run in this terminal. Configure a sessions adapter with open.");
  }
  const result = (workDir: string | null, r: ReturnType<typeof render>, ref?: string): LaunchResult => ({
    action: "launch-session", itemKey: p.itemKey, kind: p.kind, workDir, launchDir: r.launchDir,
    prompt: r.prompt, command: r.command, via, ...(ref ? { ref } : {}),
  });
  log(`→ ${p.description} (${p.itemKey})`);
  for (const l of describe(p)) log(l);
  if (opts.dryRun) {
    const preview = render(p, p.workDir ?? "{worktree}");
    log(`  prompt:      ${preview.prompt}`);
    log(`  command:     ${preview.command}`);
    log(via === "adapter" ? `  opens via:   sessions adapter, recorded for find-or-focus` : `  runs in:     this terminal`);
    return result(p.workDir, preview);
  }

  const workDir = p.checkout ? await doCheckout(p.checkout, p, log) : p.workDir!;

  if (p.checkConfig) {
    let changed: string[];
    try {
      changed = await prConfigChanges(workDir);
    } catch (e) {
      if (!opts.trustPr) throw new Error(`Couldn't check the PR for Claude config changes (${(e as Error).message}). Re-run with --trust-pr to launch anyway.`);
      changed = [];
    }
    if (changed.length && !opts.trustPr) {
      throw new Error(
        `This PR changes Claude Code config that would load when the agent starts in ${workDir}:\n` +
          changed.map((f) => `    ${f}`).join("\n") +
          `\n  Hooks in .claude/settings.json run without asking. Read the changes first, then re-run with --trust-pr,` +
          ` or set agent.launchDir so the agent starts outside the checkout.`,
      );
    }
  }

  const r = render(p, workDir);
  if (r.usesPromptFile) {
    mkdirSync(dirname(r.promptFile), { recursive: true });
    writeFileSync(r.promptFile, r.prompt);
  }

  if (sessions.adapter.open) {
    const handle = await sessions.adapter.open(r.launchDir, p.name, sessions.ctx, { command: r.command, description: p.description });
    recordLaunch({
      itemKey: p.itemKey, kind: p.kind, ref: handle?.ref, id: handle?.id,
      workDir, launchDir: r.launchDir, launchedAt: new Date().toISOString(),
    }, opts.ledgerPath);
    log(`  launched ${handle?.ref ?? "session"} in ${r.launchDir}`);
    return result(workDir, r, handle?.ref);
  }

  log(`  starting in ${r.launchDir}\n`);
  const proc = Bun.spawn(["sh", "-c", r.command], { cwd: r.launchDir, stdio: ["inherit", "inherit", "inherit"] });
  process.exitCode = await proc.exited;
  return result(workDir, r);
}
