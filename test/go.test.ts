import { describe, expect, test } from "bun:test";
import { commandSessions } from "../src/adapters/command";
import type { Wired } from "../src/collect";
import { parseConfig } from "../src/config";
import { findNeed, planSession } from "../src/launch/go";
import type { Launch } from "../src/launch/ledger";
import type { Need, PullRequest, Snapshot } from "../src/types";

const need = (itemKey: string, kind: Need["kind"] = "review"): Need => ({
  kind, priority: 1, itemKey, summary: "s", detail: "d", links: {}, target: { type: "url", url: "u" },
});

describe("findNeed", () => {
  const snap = { needs: [need("ABC-1"), need("ABC-2", "stale"), need("ABC-3"), need("ABC-1", "ci")] };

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
    schemaVersion: 3, generatedAt: "", items: [], reviewRequests: [pr], myPrs: [], errors: [],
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
