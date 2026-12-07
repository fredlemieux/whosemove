import { beforeEach, describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { parseConfig } from "../src/config";
import type { Launch } from "../src/launch/ledger";
import { claudeConfigFiles, fillText, type PlanInput, plan, render } from "../src/launch/plan";
import type { Need, PullRequest, Session, WorkItem } from "../src/types";

const theirPr: PullRequest = {
  repo: "acme/app", number: 42, title: "Add audit log", url: "https://gh/acme/app/pull/42", branch: "ABC-7-audit",
  draft: false, reviewDecision: null, ci: "SUCCESS", updatedAt: "", author: "teammate", reviews: [], lastCommitAt: null, requestedReviewers: [],
};
const reviewNeed: Need = {
  kind: "review", priority: 1, itemKey: "ABC-7", summary: "Add audit log", detail: "app #42 by teammate",
  links: { pr: theirPr.url }, target: { type: "url", url: theirPr.url },
};
const session = (over: Partial<Session> = {}): Session => ({ workspaceRef: "workspace:5", workspaceId: "UUID-5", title: "t", cwd: "/x", waiting: false, source: "cmux", ...over });

let input: PlanInput;

beforeEach(() => {
  input = {
    need: reviewNeed,
    snapshot: { items: [], reviewRequests: [theirPr], sessions: [] },
    cfg: parseConfig({ worktrees: { adapter: "git", repos: { app: "/src/app" } } }),
    ledger: [],
    cwd: "/here",
  };
});

const launch = () => {
  const p = plan(input);
  if (p.action !== "launch") throw new Error(`expected launch, got ${p.action}`);
  return p;
};

describe("plan", () => {
  describe("with the zero-config defaults", () => {
    test("works in the repo's main checkout", () => {
      expect(launch().workDir).toBe("/src/app");
    });

    test("checks nothing out", () => {
      expect(launch().checkout).toBeNull();
    });

    test("starts the agent where the work is", () => {
      expect(launch().launchDir).toBeNull();
    });

    test("skips the PR config check, since no PR code is checked out", () => {
      expect(launch().checkConfig).toBe(false);
    });

    test("uses the built-in review playbook", () => {
      expect(launch().playbook).toContain("Review pull request {url}");
    });
  });

  describe("when the repo is not configured locally", () => {
    test("works in the current directory", () => {
      input.cfg = parseConfig({});
      expect(launch().workDir).toBe("/here");
    });
  });

  describe("with the worktree strategy", () => {
    beforeEach(() => {
      input.cfg = parseConfig({ worktrees: { adapter: "git", repos: { app: "/src/app" } }, checkout: { strategy: "worktree", path: "/wt/{repoName}/{branch}" } });
    });

    test("puts a review at the path template, named for its PR", () => {
      expect(launch().workDir).toBe("/wt/app/ABC-7-audit-pr42");
    });

    test("uses the path template as it is when it names the PR", () => {
      input.cfg = parseConfig({ worktrees: { adapter: "git", repos: { app: "/src/app" } }, checkout: { strategy: "worktree", path: "/wt/{repoName}/review-{number}" } });
      expect(launch().workDir).toBe("/wt/app/review-42");
    });

    test("fetches someone else's PR by its pull ref", () => {
      expect(launch().checkout).toMatchObject({ fetch: ["fetch", "origin", "pull/42/head"] });
    });

    test("checks their PR out detached", () => {
      expect(launch().checkout).toMatchObject({ add: ["worktree", "add", "--detach", "/wt/app/ABC-7-audit-pr42", "FETCH_HEAD"] });
    });

    test("checks the PR's Claude config before starting inside it", () => {
      expect(launch().checkConfig).toBe(true);
    });

    describe("for changes on my own PR", () => {
      beforeEach(() => {
        input.need = { ...reviewNeed, kind: "changes" };
      });

      test("tracks the remote branch", () => {
        expect(launch().checkout).toMatchObject({ add: ["worktree", "add", "--track", "-b", "ABC-7-audit", "/wt/app/ABC-7-audit", "origin/ABC-7-audit"] });
      });

      test("reuses an existing local branch without resetting it", () => {
        expect(launch().checkout).toMatchObject({ addExisting: ["worktree", "add", "/wt/app/ABC-7-audit", "ABC-7-audit"] });
      });

      test("skips the config check on my own code", () => {
        expect(launch().checkConfig).toBe(false);
      });
    });

    describe("when the repo is not configured locally", () => {
      test("throws naming the repo", () => {
        input.cfg = parseConfig({ checkout: { strategy: "worktree" } });
        expect(() => plan(input)).toThrow("acme/app");
      });
    });
  });

  describe("with an explicit checkout.repos entry", () => {
    test("prefers it over the repo name match", () => {
      input.cfg = parseConfig({ worktrees: { adapter: "git", repos: { app: "/src/app" } }, checkout: { strategy: "none", repos: { "acme/app": "/other/app" } } });
      expect(launch().workDir).toBe("/other/app");
    });
  });

  describe("with a launchDir", () => {
    beforeEach(() => {
      input.cfg = parseConfig({
        worktrees: { adapter: "git", repos: { app: "/src/app" } },
        checkout: { strategy: "worktree", path: "/wt/{branch}" },
        agent: { launchDir: "~/.claude", command: "claude {prompt} --add-dir {worktree}" },
      });
    });

    test("starts the agent there, with ~ expanded", () => {
      expect(launch().launchDir).toBe(`${homedir()}/.claude`);
    });

    test("skips the config check, since the checkout's settings are not loaded", () => {
      expect(launch().checkConfig).toBe(false);
    });
  });

  describe("with the command checkout strategy", () => {
    beforeEach(() => {
      input.cfg = parseConfig({ checkout: { strategy: "command", run: "my-wt {repo} {number}" } });
    });

    test("leaves the work directory to the command", () => {
      expect(launch().workDir).toBeNull();
    });

    test("fills the command's placeholders shell-quoted", () => {
      expect(launch().checkout).toEqual({ type: "command", line: "my-wt 'acme/app' '42'" });
    });
  });

  describe("when the ticket has two worktrees and only one is on the PR's branch", () => {
    const wt = (path: string, branch: string) => ({ repo: "app", path, branch, lastCommitAt: null });
    const itemWith = (...worktrees: ReturnType<typeof wt>[]): WorkItem => ({ key: "ABC-7", kind: "ticket", title: "t", ticket: null, worktrees, prs: [], sessions: [], stage: "building" });

    test("works in the one on the PR's branch", () => {
      input.snapshot = { ...input.snapshot, items: [itemWith(wt("/wt/other-fix", "ABC-7-other"), wt("/wt/audit", "ABC-7-audit"))] };
      input.cfg = parseConfig({ checkout: { strategy: "worktree" } });
      expect(launch().workDir).toBe("/wt/audit");
    });

    describe("and none is on the PR's branch", () => {
      test("falls back to the checkout strategy", () => {
        input.snapshot = { ...input.snapshot, items: [itemWith(wt("/wt/other-fix", "ABC-7-other"))] };
        input.cfg = parseConfig({ worktrees: { adapter: "git", repos: { app: "/src/app" } }, checkout: { strategy: "worktree", path: "/wt/{branch}" } });
        expect(launch().workDir).toBe("/wt/ABC-7-audit-pr42");
      });
    });
  });

  describe("when the item already has a local worktree", () => {
    test("works there instead of checking out again", () => {
      const item: WorkItem = { key: "ABC-7", kind: "ticket", title: "t", ticket: null, worktrees: [{ repo: "app", path: "/wt/mine", branch: "ABC-7-audit", lastCommitAt: null }], prs: [], sessions: [], stage: "building" };
      input.snapshot = { ...input.snapshot, items: [item] };
      input.cfg = parseConfig({ checkout: { strategy: "worktree" } });
      expect(launch().workDir).toBe("/wt/mine");
    });
  });

  describe("when work already launched a session that is still running", () => {
    test("focuses it", () => {
      const launched: Launch = { itemKey: "ABC-7", kind: "review", id: "UUID-5", workDir: "/w", launchDir: "/w", launchedAt: "2026-12-01T10:00:00Z" };
      input.ledger = [launched];
      input.snapshot = { ...input.snapshot, sessions: [session()] };
      expect(plan(input)).toMatchObject({ action: "focus", ref: "workspace:5" });
    });
  });

  describe("when a launched session is running but I ask for a new one", () => {
    test("launches anyway", () => {
      input.ledger = [{ itemKey: "ABC-7", kind: "review", id: "UUID-5", workDir: "/w", launchDir: "/w", launchedAt: "2026-12-01T10:00:00Z" }];
      input.snapshot = { ...input.snapshot, sessions: [session()] };
      expect(plan({ ...input, forceNew: true }).action).toBe("launch");
    });
  });

  describe("when an agent is already working on the item in a desktop app", () => {
    const inApp = session({ workspaceRef: "", workspaceId: undefined, source: "hook", app: { name: "Conductor", url: "conductor://workspace?id=00000000-1111-2222-3333-444444444444" } });
    const withSessions = (sessions: Session[]) => {
      const item: WorkItem = { key: "ABC-7", kind: "ticket", title: "t", ticket: null, worktrees: [], prs: [], sessions, stage: "building" };
      input.snapshot = { ...input.snapshot, items: [item], sessions };
    };

    test("opens it in the app", () => {
      withSessions([inApp]);
      expect(plan(input)).toMatchObject({ action: "open-app", url: "conductor://workspace?id=00000000-1111-2222-3333-444444444444" });
    });

    describe("and work launched a session for it too", () => {
      beforeEach(() => {
        input.ledger = [{ itemKey: "ABC-7", kind: "review", id: "UUID-5", workDir: "/w", launchDir: "/w", launchedAt: "2026-12-01T10:00:00Z" }];
      });

      test("opens the app's agent when it's waiting on me", () => {
        withSessions([{ ...inApp, waiting: true, updatedAt: "2026-12-01T09:00:00Z" }, session({ updatedAt: "2026-12-01T11:00:00Z" })]);
        expect(plan(input).action).toBe("open-app");
      });

      test("opens the app's agent when it was active more recently", () => {
        withSessions([{ ...inApp, updatedAt: "2026-12-01T12:00:00Z" }, session({ updatedAt: "2026-12-01T11:00:00Z" })]);
        expect(plan(input).action).toBe("open-app");
      });

      test("opens the app's agent when it's still working and the launched one has finished since", () => {
        withSessions([{ ...inApp, state: "working", updatedAt: "2026-12-01T09:00:00Z" }, session({ state: "finished", updatedAt: "2026-12-01T11:00:00Z" })]);
        expect(plan(input).action).toBe("open-app");
      });

      test("focuses the launched session when it was active more recently", () => {
        withSessions([{ ...inApp, updatedAt: "2026-12-01T10:00:00Z" }, session({ updatedAt: "2026-12-01T11:00:00Z" })]);
        expect(plan(input)).toMatchObject({ action: "focus", ref: "workspace:5" });
      });

      test("focuses the launched session when neither says when it was active", () => {
        withSessions([inApp, session()]);
        expect(plan(input)).toMatchObject({ action: "focus", ref: "workspace:5" });
      });
    });

    test("launches a new one when I ask for it", () => {
      withSessions([inApp]);
      expect(plan({ ...input, forceNew: true }).action).toBe("launch");
    });

    describe("but its workspace is archived", () => {
      test("launches a new one", () => {
        withSessions([{ ...inApp, app: { ...inApp.app!, archived: true } }]);
        expect(plan(input).action).toBe("launch");
      });
    });
  });

  describe("when the launched session has ended", () => {
    test("launches a new one", () => {
      input.ledger = [{ itemKey: "ABC-7", kind: "review", id: "GONE", workDir: "/w", launchDir: "/w", launchedAt: "2026-12-01T10:00:00Z" }];
      expect(plan(input).action).toBe("launch");
    });
  });

  describe("for an agent waiting on me", () => {
    test("focuses that agent's session", () => {
      input.need = { ...reviewNeed, kind: "agent", target: { type: "workspace", ref: "workspace:9" } };
      expect(plan(input)).toMatchObject({ action: "focus", ref: "workspace:9" });
    });

    test("passes along the agent's tab", () => {
      input.need = { ...reviewNeed, kind: "agent", target: { type: "workspace", ref: "workspace:9", surface: "tab-3" } };
      expect(plan(input)).toMatchObject({ action: "focus", surface: "tab-3" });
    });
  });

  describe("for a kind with no playbook", () => {
    test("throws naming the config key to add", () => {
      input.need = { ...reviewNeed, kind: "merge" };
      expect(() => plan(input)).toThrow("playbooks.merge");
    });
  });

  describe("when a playbook is set to null", () => {
    test("treats the kind as having no playbook", () => {
      input.cfg = parseConfig({ playbooks: { review: null } });
      expect(() => plan(input)).toThrow("playbooks.review");
    });
  });
});

describe("render", () => {
  test("fills the prompt's placeholders", () => {
    input.cfg = parseConfig({ playbooks: { review: "Look at {repo} #{number} in {worktree}" } });
    expect(render(launch(), "/w").prompt).toBe("Look at acme/app #42 in /w");
  });

  test("shell-quotes the prompt in the agent command", () => {
    input.cfg = parseConfig({ playbooks: { review: "it's {number}" } });
    expect(render(launch(), "/w").command).toBe(`claude 'it'\\''s 42'`);
  });

  test("starts in the work directory when no launchDir is set", () => {
    expect(render(launch(), "/w").launchDir).toBe("/w");
  });

  test("notices when the agent reads the prompt from a file", () => {
    input.cfg = parseConfig({ agent: { command: "my-agent --file {promptFile}" } });
    expect(render(launch(), "/w").usesPromptFile).toBe(true);
  });
});

describe("the {where} sentence in the default review prompt", () => {
  describe("when nothing is checked out", () => {
    test("warns that the PR's branch is not in the repo", () => {
      expect(render(launch(), "/src/app").prompt).toContain("is NOT checked out there");
    });

    test("tells the agent to read the diff instead", () => {
      expect(render(launch(), "/src/app").prompt).toContain("gh pr diff 42 -R acme/app");
    });
  });

  describe("when the PR is checked out in a worktree", () => {
    test("says the code is there", () => {
      input.cfg = parseConfig({ worktrees: { adapter: "git", repos: { app: "/src/app" } }, checkout: { strategy: "worktree", path: "/wt/{branch}" } });
      expect(render(launch(), "/wt/ABC-7-audit").prompt).toContain("The PR's code is checked out at /wt/ABC-7-audit.");
    });
  });

  describe("for changes on my own PR with nothing checked out", () => {
    test("asks the agent to confirm the branch before editing", () => {
      input.need = { ...reviewNeed, kind: "changes" };
      expect(render(launch(), "/src/app").prompt).toContain("Check that branch ABC-7-audit is checked out");
    });
  });
});

describe("the {where} sentence when the repo isn't configured", () => {
  test("doesn't claim the current folder is the repository", () => {
    input.cfg = parseConfig({});
    expect(render(launch(), "/here").prompt).not.toContain("The repository is at");
  });

  test("points a review at gh pr diff", () => {
    input.cfg = parseConfig({});
    expect(render(launch(), "/here").prompt).toContain("not checked out locally");
  });
});

describe("fillText", () => {
  test("leaves unknown placeholders visible", () => {
    expect(fillText("{a} {b}", { a: "x" })).toBe("x {b}");
  });
});

describe("claudeConfigFiles", () => {
  test("flags project settings", () => {
    expect(claudeConfigFiles([".claude/settings.json"])).toEqual([".claude/settings.json"]);
  });

  test("flags a nested CLAUDE.md", () => {
    expect(claudeConfigFiles(["packages/api/CLAUDE.md"])).toEqual(["packages/api/CLAUDE.md"]);
  });

  test("flags .mcp.json at the root", () => {
    expect(claudeConfigFiles([".mcp.json"])).toEqual([".mcp.json"]);
  });

  test("ignores ordinary source files", () => {
    expect(claudeConfigFiles(["src/claude.ts", "docs/CLAUDE-notes.md"])).toEqual([]);
  });
});
