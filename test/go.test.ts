import { describe, expect, test } from "bun:test";
import { commandSessions } from "../src/adapters/command";
import type { Wired } from "../src/collect";
import { parseConfig } from "../src/config";
import { findNeed, parseSelector, planSession } from "../src/launch/go";
import type { Launch } from "../src/launch/ledger";
import type { Need, PullRequest, Snapshot, WorkItem } from "../src/types";

const need = (itemKey: string, kind: Need["kind"] = "review"): Need => ({
  kind, priority: 1, itemKey, summary: "s", detail: "d", links: {}, target: { type: "url", url: "u" },
});

describe("findNeed", () => {
  const snap = { needs: [need("ABC-1"), need("ABC-2", "stale"), need("ABC-3"), need("ABC-1", "ci")], items: [], reviewRequests: [], myPrs: [] };

  test("takes a number from the list without stale items", () => {
    expect(findNeed(snap, "2", false)?.itemKey).toBe("ABC-3");
  });

  test("counts stale items with --all", () => {
    expect(findNeed(snap, "2", true)?.itemKey).toBe("ABC-2");
  });

  test("finds a key regardless of case", () => {
    expect(findNeed(snap, "abc-3", false)?.itemKey).toBe("ABC-3");
  });

  test("takes the most urgent need for a key with several", () => {
    expect(findNeed(snap, "ABC-1", false)?.kind).toBe("review");
  });

  test("finds nothing for an unknown key", () => {
    expect(findNeed(snap, "XYZ-9", false)).toBeUndefined();
  });
});

describe("planSession", () => {
  const pr: PullRequest = {
    repo: "acme/app", number: 7, title: "t", url: "https://gh/7", branch: "ABC-7-x", draft: false, reviewDecision: null,
    ci: null, updatedAt: "", author: "teammate", reviews: [], lastCommitAt: null, requestedReviewers: [],
  };
  const snap: Snapshot = {
    schemaVersion: 4, generatedAt: "", items: [], reviewRequests: [pr], myPrs: [], features: [], errors: [],
    needs: [], sessions: [], // saved before the launch: no sessions
  };
  const launched: Launch = { itemKey: "ABC-7", kind: "review", ref: "@5", workDir: "/w", launchDir: "/w", launchedAt: "2026-12-01T12:00:00Z" };
  const sessionsSaying = (json: string): Wired<"sessions"> => ({
    adapter: commandSessions({ adapter: "command", run: `echo '${json}'` }), ctx: { now: 0, env: process.env }, label: "sessions",
  });
  const reviewNeed: Need = { ...need("ABC-7"), links: { pr: pr.url } };
  const base = { need: reviewNeed, snap, cfg: parseConfig({}), ledger: [launched], cwd: "/here", forceNew: false };

  describe("when a session launched seconds ago is running but missing from the saved list", () => {
    test("focuses it instead of launching a duplicate", async () => {
      const p = await planSession({ ...base, sessions: sessionsSaying('[{"cwd":"/w","workspaceRef":"@5"}]') });
      expect(p).toMatchObject({ action: "focus", ref: "@5" });
    });
  });

  describe("when that session has gone", () => {
    test("launches a new one", async () => {
      expect((await planSession({ ...base, sessions: sessionsSaying("[]") })).action).toBe("launch");
    });
  });

  describe("when the sessions adapter fails", () => {
    test("falls back to the saved list", async () => {
      expect((await planSession({ ...base, sessions: sessionsSaying("not json") })).action).toBe("launch");
    });
  });
});

describe("parseSelector", () => {
  test("reads a small number as a list position", () => {
    expect(parseSelector("3")).toEqual({ by: "position", n: 3 });
  });

  test("reads pr:N as a PR number", () => {
    expect(parseSelector("pr:8727")).toEqual({ by: "pr", number: 8727 });
  });

  test("reads #N as a PR number", () => {
    expect(parseSelector("#8727")).toEqual({ by: "pr", number: 8727 });
  });

  test("reads anything else as a key", () => {
    expect(parseSelector("ABC-1")).toEqual({ by: "key", key: "ABC-1" });
  });
});

describe("findNeed for a PR", () => {
  const myPr: PullRequest = {
    repo: "acme/app", number: 8727, title: "Mine", url: "https://gh/8727", branch: "ABC-9-x", draft: false, reviewDecision: null,
    ci: "SUCCESS", updatedAt: "", author: "me", reviews: [], lastCommitAt: null, requestedReviewers: ["rev"],
  };
  const item: WorkItem = {
    key: "ABC-9", kind: "ticket", title: "t", ticket: null, prs: [myPr], sessions: [], stage: "in-review",
    worktrees: [{ repo: "app", path: "/wt/ABC-9-x", branch: "ABC-9-x", lastCommitAt: null }],
  };
  const waitingSnap = {
    needs: [need("ABC-1")], items: [item], reviewRequests: [],
    myPrs: [{ itemKey: "ABC-9", pr: myPr, status: "review pending from rev", waitingOn: "reviewers" as const, since: null }],
  };

  describe("waiting on reviewers, so not in the list", () => {
    test("is reached by pr:N", () => {
      expect(findNeed(waitingSnap, "pr:8727", false)).toMatchObject({ kind: "waiting", itemKey: "ABC-9" });
    });

    test("opens the PR", () => {
      expect(findNeed(waitingSnap, "pr:8727", false)?.target).toEqual({ type: "url", url: "https://gh/8727" });
    });

    test("says what it is waiting on", () => {
      expect(findNeed(waitingSnap, "pr:8727", false)?.detail).toBe("app #8727 review pending from rev");
    });

    test("is reached by a bare number bigger than the list", () => {
      expect(findNeed(waitingSnap, "8727", false)?.itemKey).toBe("ABC-9");
    });

    test("is reached by its ticket key", () => {
      expect(findNeed(waitingSnap, "abc-9", false)?.kind).toBe("waiting");
    });
  });

  describe("that already has a need in the list", () => {
    test("uses that need", () => {
      const ci: Need = { ...need("ABC-9", "ci"), links: { pr: "https://gh/8727" } };
      expect(findNeed({ ...waitingSnap, needs: [ci] }, "pr:8727", false)?.kind).toBe("ci");
    });
  });

  describe("for a number that is in neither list", () => {
    test("finds nothing", () => {
      expect(findNeed(waitingSnap, "pr:1", false)).toBeUndefined();
    });
  });

  describe("for a key with only a worktree", () => {
    test("opens the worktree", () => {
      const wtOnly = { ...item, key: "ABC-5", prs: [] };
      expect(findNeed({ ...waitingSnap, items: [wtOnly] }, "ABC-5", false)?.target).toMatchObject({ type: "worktree", path: "/wt/ABC-9-x" });
    });
  });
});
