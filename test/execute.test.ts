import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandSessions } from "../src/adapters/command";
import { run } from "../src/adapters/exec";
import type { Wired } from "../src/collect";
import { parseConfig } from "../src/config";
import { executeLaunch } from "../src/launch/execute";
import { readLedger } from "../src/launch/ledger";
import { plan } from "../src/launch/plan";
import type { Need, PullRequest } from "../src/types";

/**
 * End to end against real git: a bare "origin" with a PR ref, a clone, and a fake
 * sessions adapter that records the command it was asked to run.
 */

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
});

let root: string;
let clone: string;
const git = (dir: string, ...args: string[]) => run(["git", "-C", dir, ...args]);

async function commit(dir: string, file: string, content: string, msg: string) {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), content);
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", msg);
}

beforeAll(async () => {
  spyOn(console, "log").mockImplementation(() => {});
  root = mkdtempSync(join(tmpdir(), "work-exec-"));
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  await run(["git", "init", "-q", "--bare", "-b", "main", origin]);
  await run(["git", "init", "-q", "-b", "main", seed]);
  await commit(seed, "README.md", "hi", "init");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "-q", "origin", "main");
  // PR 7: an ordinary change. PR 8: changes Claude settings.
  await git(seed, "checkout", "-q", "-b", "feat/plain");
  await commit(seed, "src/a.ts", "export {}", "plain");
  await git(seed, "push", "-q", "origin", "feat/plain", "feat/plain:refs/pull/7/head");
  await git(seed, "checkout", "-q", "main");
  await git(seed, "checkout", "-q", "-b", "feat/hooks");
  await commit(seed, ".claude/settings.json", '{"hooks":{}}', "hooks");
  await git(seed, "push", "-q", "origin", "feat/hooks", "feat/hooks:refs/pull/8/head");
  // My own PR branch.
  await git(seed, "checkout", "-q", "main");
  await git(seed, "checkout", "-q", "-b", "ABC-1-mine");
  await commit(seed, "src/mine.ts", "export {}", "mine");
  await git(seed, "push", "-q", "origin", "ABC-1-mine");
  clone = join(root, "app");
  await run(["git", "clone", "-q", origin, clone]);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const pr = (over: Partial<PullRequest>): PullRequest => ({
  repo: "acme/app", number: 7, title: "Plain change", url: "https://gh/acme/app/pull/7", branch: "feat/plain",
  draft: false, reviewDecision: null, ci: null, updatedAt: "", author: "teammate", reviews: [], lastCommitAt: null, requestedReviewers: [], ...over,
});

function setup(p: PullRequest, kind: Need["kind"], extra: Record<string, unknown> = {}) {
  const need: Need = { kind, priority: 1, itemKey: `PR-${p.number}`, summary: p.title, detail: "", links: { pr: p.url }, target: { type: "url", url: p.url } };
  const cfg = parseConfig({
    worktrees: { adapter: "git", repos: { app: clone } },
    checkout: { strategy: "worktree", path: join(root, "wt/{branch}") },
    agent: { command: "my-agent {prompt}" },
    ...extra,
  });
  const p0 = plan({ need, snapshot: { items: [], reviewRequests: [p], sessions: [] }, cfg, ledger: [], cwd: root });
  if (p0.action !== "launch") throw new Error("expected a launch plan");
  return p0;
}

let opened: string;
let ledgerPath: string;
let sessions: Wired<"sessions">;

beforeEach(() => {
  opened = join(mkdtempSync(join(root, "run-")), "opened.txt");
  ledgerPath = join(root, `ledger-${Math.random()}.json`);
  sessions = {
    adapter: commandSessions({ adapter: "command", run: "echo []", open: `printf '%s' {command} > ${opened}; echo workspace:77` }),
    ctx: { now: 0, env: process.env },
    label: "sessions (command)",
  };
});

describe("executeLaunch", () => {
  describe("reviewing an ordinary PR", () => {
    test("checks out the PR's code", async () => {
      await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect(existsSync(join(root, "wt/feat-plain-pr7/src/a.ts"))).toBe(true);
    });

    test("opens a session running the agent with the playbook prompt", async () => {
      await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect(readFileSync(opened, "utf-8")).toStartWith("my-agent 'Review pull request https://gh/acme/app/pull/7");
    });

    test("records the session so the next run can focus it", async () => {
      await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect(readLedger(ledgerPath)[0]).toMatchObject({ itemKey: "PR-7", kind: "review", ref: "workspace:77" });
    });
  });

  describe("reviewing a PR that changes Claude settings", () => {
    const hooksPr = () => pr({ number: 8, branch: "feat/hooks", url: "https://gh/acme/app/pull/8", title: "Hooks" });

    test("refuses, naming the changed file", async () => {
      await expect(executeLaunch(setup(hooksPr(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath })).rejects.toThrow(".claude/settings.json");
    });

    test("opens no session when it refuses", async () => {
      await executeLaunch(setup(hooksPr(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath }).catch(() => {});
      expect(existsSync(opened)).toBe(false);
    });

    test("launches with --trust-pr", async () => {
      await executeLaunch(setup(hooksPr(), "review"), sessions, { dryRun: false, trustPr: true, ledgerPath });
      expect(existsSync(opened)).toBe(true);
    });

    test("launches when the agent starts outside the checkout", async () => {
      const p = setup(hooksPr(), "review", { agent: { command: "my-agent {prompt}", launchDir: root } });
      await executeLaunch(p, sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect(existsSync(opened)).toBe(true);
    });
  });

  describe("reviewing a PR again after it changed", () => {
    const again = () => pr({ number: 20, branch: "feat/again", url: "https://gh/acme/app/pull/20", title: "Again" });
    let author: string;

    beforeEach(async () => {
      author = mkdtempSync(join(root, "author-"));
      await run(["git", "clone", "-q", join(root, "origin.git"), author]);
      await git(author, "checkout", "-q", "-b", "feat/again");
      await commit(author, "v.txt", "one", "first version");
      await git(author, "push", "-q", "-f", "origin", "feat/again:refs/pull/20/head");
      rmSync(join(root, "wt/feat-again-pr20"), { recursive: true, force: true });
      await git(clone, "worktree", "prune");
      await executeLaunch(setup(again(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      await commit(author, "v.txt", "two", "second version");
      await git(author, "push", "-q", "-f", "origin", "feat/again:refs/pull/20/head");
    });

    test("reviews the PR's latest commit", async () => {
      await executeLaunch(setup(again(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect(readFileSync(join(root, "wt/feat-again-pr20/v.txt"), "utf-8")).toBe("two");
    });

    describe("when the earlier review left uncommitted changes", () => {
      beforeEach(() => writeFileSync(join(root, "wt/feat-again-pr20/v.txt"), "edited"));

      test("refuses", async () => {
        await expect(executeLaunch(setup(again(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath })).rejects.toThrow("uncommitted changes");
      });

      test("keeps the changes", async () => {
        await executeLaunch(setup(again(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath }).catch(() => {});
        expect(readFileSync(join(root, "wt/feat-again-pr20/v.txt"), "utf-8")).toBe("edited");
      });
    });

    describe("when the folder is on a branch", () => {
      beforeEach(() => git(join(root, "wt/feat-again-pr20"), "checkout", "-q", "-b", "my-work"));

      test("refuses, since it's someone's work", async () => {
        await expect(executeLaunch(setup(again(), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath })).rejects.toThrow('on branch "my-work"');
      });
    });
  });

  describe("fixing my own PR", () => {
    test("checks the branch out tracking origin", async () => {
      await executeLaunch(setup(pr({ number: 9, branch: "ABC-1-mine" }), "changes"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect((await git(join(root, "wt/ABC-1-mine"), "rev-parse", "--abbrev-ref", "@{u}")).trim()).toBe("origin/ABC-1-mine");
    });
  });

  describe("fixing my own PR when the branch has unpushed local work", () => {
    test("keeps the local commits", async () => {
      await git(clone, "branch", "-q", "ABC-2-local", "origin/main");
      await git(clone, "push", "-q", "origin", "ABC-2-local");
      await git(clone, "checkout", "-q", "ABC-2-local");
      await commit(clone, "local.txt", "unpushed", "local only");
      const localHead = (await git(clone, "rev-parse", "HEAD")).trim();
      await git(clone, "checkout", "-q", "main");
      await executeLaunch(setup(pr({ number: 10, branch: "ABC-2-local" }), "changes"), sessions, { dryRun: false, trustPr: false, ledgerPath });
      expect((await git(join(root, "wt/ABC-2-local"), "rev-parse", "HEAD")).trim()).toBe(localHead);
    });
  });

  describe("with --dry-run", () => {
    test("creates no worktree", async () => {
      await executeLaunch(setup(pr({ number: 11, branch: "feat/dry" }), "review"), sessions, { dryRun: true, trustPr: false, ledgerPath });
      expect(existsSync(join(root, "wt/feat-dry"))).toBe(false);
    });

    test("opens no session", async () => {
      await executeLaunch(setup(pr({ number: 11, branch: "feat/dry" }), "review"), sessions, { dryRun: true, trustPr: false, ledgerPath });
      expect(existsSync(opened)).toBe(false);
    });
  });
  describe("reporting what it did", () => {
    let logged: string[];
    const log = (l: string) => { logged.push(l); };

    beforeEach(() => {
      logged = [];
    });

    test("returns the ref the sessions adapter gave the new session", async () => {
      const r = await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath, log });
      expect(r.ref).toBe("workspace:77");
    });

    test("returns the directory it checked out", async () => {
      const r = await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath, log });
      expect(r.workDir).toBe(join(root, "wt/feat-plain-pr7"));
    });

    test("sends its progress to the given log", async () => {
      await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: false, trustPr: false, ledgerPath, log });
      expect(logged[0]).toStartWith("→ ");
    });

    test("returns the prompt on a dry run", async () => {
      const r = await executeLaunch(setup(pr({}), "review"), sessions, { dryRun: true, trustPr: false, ledgerPath, log });
      expect(r.prompt).toContain("https://gh/acme/app/pull/7");
    });
  });

  describe("when a session must open through the adapter but the adapter can't open one", () => {
    test("refuses instead of running the agent in this terminal", async () => {
      const noOpen: Wired<"sessions"> = { ...sessions, adapter: commandSessions({ adapter: "command", run: "echo []" }) };
      await expect(
        executeLaunch(setup(pr({}), "review"), noOpen, { dryRun: true, trustPr: false, ledgerPath, requireAdapter: true }),
      ).rejects.toThrow("can't open sessions");
    });
  });
});
