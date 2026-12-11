import { beforeEach, describe, expect, test } from "bun:test";
import { ciState, mergeAsync, rerunFailed } from "../src/adapters/github";
import type { PullRequest } from "../src/types";

const pr = { repo: "acme/app", number: 7 } as PullRequest;

describe("mergeAsync", () => {
  let calls: string[][];
  let answers: object[];
  let clock: number;
  const deps = () => ({
    api: async (args: string[]) => (calls.push(args), JSON.stringify(answers.shift() ?? { status: "pending", details: { uuid: "U1" } })),
    sleep: async (ms: number) => void (clock += ms),
    now: () => clock,
    waitMs: 9_000,
  });

  beforeEach(() => {
    calls = [];
    clock = 0;
  });

  describe("when GitHub merges it straight away", () => {
    beforeEach(() => {
      answers = [{ status: "merged", details: { sha: "abc" } }];
    });

    test("asks for a squash merge through the async API", async () => {
      await mergeAsync(pr, "HEAD1", deps());
      expect(calls[0]!.slice(0, 3)).toEqual(["-X", "PUT", "repos/acme/app/pulls/7/merge-async"]);
    });

    test("pins the merge to the commit that was checked", async () => {
      await mergeAsync(pr, "HEAD1", deps());
      expect(calls[0]).toContain("sha=HEAD1");
    });

    test("squashes", async () => {
      await mergeAsync(pr, "HEAD1", deps());
      expect(calls[0]).toContain("merge_method=squash");
    });

    test("says it merged", async () => {
      expect(await mergeAsync(pr, "HEAD1", deps())).toBe("merged");
    });
  });

  describe("when GitHub is still merging, then finishes", () => {
    beforeEach(() => {
      answers = [{ status: "pending", details: { uuid: "U1" } }, { status: "pending", details: { uuid: "U1" } }, { status: "merged", details: {} }];
    });

    test("asks about that merge request until it's done", async () => {
      await mergeAsync(pr, "HEAD1", deps());
      expect(calls.slice(1)).toEqual([["repos/acme/app/pulls/7/merge-async/U1"], ["repos/acme/app/pulls/7/merge-async/U1"]]);
    });

    test("says it merged", async () => {
      expect(await mergeAsync(pr, "HEAD1", deps())).toBe("merged");
    });
  });

  describe("when the branch has a merge queue", () => {
    const queued = { ...pr, mergeQueue: true };

    beforeEach(() => {
      answers = [{ status: "enqueued", details: { message: "queued" } }];
    });

    test("sends no merge method or commit, which a queue refuses", async () => {
      await mergeAsync(queued, "HEAD1", deps());
      expect(calls[0]).toEqual(["-X", "PUT", "repos/acme/app/pulls/7/merge-async"]);
    });

    test("says it joined the queue", async () => {
      expect(await mergeAsync(queued, "HEAD1", deps())).toBe("queued");
    });
  });

  describe("when GitHub is still merging after the wait", () => {
    beforeEach(() => {
      answers = [];
    });

    test("stops asking and says it's still going", async () => {
      expect(await mergeAsync(pr, "HEAD1", deps())).toBe("pending");
    });

    test("waits no longer than it was told to", async () => {
      await mergeAsync(pr, "HEAD1", deps());
      expect(clock).toBeLessThanOrEqual(9_000);
    });
  });

  describe("when the merge fails", () => {
    beforeEach(() => {
      answers = [{ status: "pending", details: { uuid: "U1" } }, { status: "failed", details: { message: "Head branch was modified" } }];
    });

    test("throws GitHub's reason", async () => {
      expect(mergeAsync(pr, "HEAD1", deps())).rejects.toThrow("Head branch was modified");
    });
  });
});

describe("rerunFailed", () => {
  let calls: string[][];
  let runs: object[];
  let checks: object[] = [];
  const run = (id: number, workflow_id: number, conclusion: string | null, created_at = "2026-12-01T10:00:00Z") => ({ id, workflow_id, conclusion, created_at });
  const deps = () => ({
    api: async (args: string[]) => (calls.push(args),
      args[0]!.includes("/actions/runs?") ? JSON.stringify({ workflow_runs: runs })
        : args[0]!.includes("/check-runs?") ? JSON.stringify({ check_runs: checks }) : ""),
  });
  const reruns = () => calls.filter((c) => c[0] === "-X").map((c) => c[2]);

  beforeEach(() => {
    calls = [];
  });

  describe("with a failed and a passed workflow", () => {
    beforeEach(() => {
      runs = [run(1, 10, "failure"), run(2, 20, "success")];
    });

    test("looks at the runs on that commit", async () => {
      await rerunFailed(pr, "HEAD1", deps());
      expect(calls[0]).toEqual(["repos/acme/app/actions/runs?head_sha=HEAD1&per_page=100"]);
    });

    test("reruns the failed jobs of the failed run only", async () => {
      await rerunFailed(pr, "HEAD1", deps());
      expect(reruns()).toEqual(["repos/acme/app/actions/runs/1/rerun-failed-jobs"]);
    });

    test("says how many runs it restarted", async () => {
      expect(await rerunFailed(pr, "HEAD1", deps())).toBe(1);
    });
  });

  describe("when a workflow failed, then passed on a later run", () => {
    beforeEach(() => {
      runs = [run(2, 10, "success", "2026-12-01T11:00:00Z"), run(1, 10, "failure", "2026-12-01T10:00:00Z"), run(3, 20, "timed_out")];
    });

    test("leaves the replaced run alone", async () => {
      await rerunFailed(pr, "HEAD1", deps());
      expect(reruns()).toEqual(["repos/acme/app/actions/runs/3/rerun-failed-jobs"]);
    });
  });

  describe("with nothing failed in GitHub Actions", () => {
    beforeEach(() => {
      runs = [run(1, 10, "success"), run(2, 20, null)];
    });

    test("throws, saying there's nothing to rerun", async () => {
      expect(rerunFailed(pr, "HEAD1", deps())).rejects.toThrow("no failed GitHub Actions runs");
    });
  });

  describe("when what failed is another app's check", () => {
    beforeEach(() => {
      runs = [run(1, 10, "success")];
      checks = [{ name: "Approval Gate", conclusion: "failure", app: { slug: "gatekeeper" } }, { name: "build", conclusion: "success", app: { slug: "github-actions" } }];
    });

    test("names it", async () => {
      expect(rerunFailed(pr, "HEAD1", deps())).rejects.toThrow("failing: Approval Gate, which isn't GitHub Actions");
    });
  });
});

describe("ciState", () => {
  const gate = { name: "Approval Gate", status: "COMPLETED", conclusion: "FAILURE" };
  const passed = { name: "build", status: "COMPLETED", conclusion: "SUCCESS" };
  const running = { name: "tests", status: "IN_PROGRESS", conclusion: null };
  const rollup = (state: string, ...nodes: object[]) => ({ state, contexts: { nodes } });
  const ignore = ["Approval Gate"];

  describe("with no checks ignored", () => {
    test("is GitHub's rollup state", () => {
      expect(ciState(rollup("FAILURE", gate, passed), [])).toBe("FAILURE");
    });
  });

  describe("when only an ignored check fails and the rest passed", () => {
    test("is green", () => {
      expect(ciState(rollup("FAILURE", gate, passed), ignore)).toBe("SUCCESS");
    });
  });

  describe("when an ignored check fails and another is still running", () => {
    test("is running", () => {
      expect(ciState(rollup("FAILURE", gate, passed, running), ignore)).toBe("PENDING");
    });
  });

  describe("when a counted check fails too", () => {
    test("is failing", () => {
      expect(ciState(rollup("FAILURE", gate, { ...passed, conclusion: "TIMED_OUT" }), ignore)).toBe("FAILURE");
    });
  });

  describe("with a failed commit status", () => {
    test("is that status's state", () => {
      expect(ciState(rollup("FAILURE", gate, { context: "ci/legacy", state: "ERROR" }), ignore)).toBe("ERROR");
    });
  });

  describe("when no ignored check is on the commit", () => {
    test("is GitHub's rollup state", () => {
      expect(ciState(rollup("PENDING", passed, running), ignore)).toBe("PENDING");
    });
  });

  describe("with no CI at all", () => {
    test("is none", () => {
      expect(ciState(null, ignore)).toBeNull();
    });
  });
});
