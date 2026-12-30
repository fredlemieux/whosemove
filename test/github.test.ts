import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ciState, decisionOf, mergeAsync, needsRuns, rerunFailed, retarget, toPr, withRuns } from "../src/adapters/github";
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

    describe("when a check failed and its rerun passed", () => {
      test("is green", () => {
        const stale = { ...passed, conclusion: "FAILURE", startedAt: "2026-12-28T21:35:42Z" };
        const rerun = { ...passed, startedAt: "2026-12-28T21:49:03Z" };
        expect(ciState(rollup("FAILURE", stale, rerun), [])).toBe("SUCCESS");
      });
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

  describe("when a counted check failed and its rerun passed", () => {
    const stale = { ...passed, name: "PR rules", conclusion: "FAILURE", startedAt: "2026-12-28T21:35:42Z" };
    const rerun = { ...passed, name: "PR rules", startedAt: "2026-12-28T21:49:03Z" };

    test("is green", () => {
      expect(ciState(rollup("FAILURE", gate, stale, rerun, passed), ignore)).toBe("SUCCESS");
    });

    test("is green whichever order GitHub lists the runs in", () => {
      expect(ciState(rollup("FAILURE", gate, rerun, stale, passed), ignore)).toBe("SUCCESS");
    });
  });

  describe("when a counted check passed and its rerun failed", () => {
    test("is failing", () => {
      const old = { ...passed, startedAt: "2026-12-28T21:35:42Z" };
      const rerun = { ...passed, conclusion: "FAILURE", startedAt: "2026-12-28T21:49:03Z" };
      expect(ciState(rollup("FAILURE", gate, old, rerun), ignore)).toBe("FAILURE");
    });
  });

  describe("when a counted check failed and its rerun is queued", () => {
    test("is running", () => {
      const failed = { ...passed, conclusion: "FAILURE", startedAt: "2026-12-28T21:35:42Z" };
      const queued = { name: "build", status: "QUEUED", conclusion: null, startedAt: null };
      expect(ciState(rollup("PENDING", gate, failed, queued), ignore)).toBe("PENDING");
    });
  });

  describe("when two workflows each have a check of the same name", () => {
    const suite = (workflow: string) => ({ workflowRun: { event: "pull_request", workflow: { name: workflow } } });

    test("is failing when the earlier one failed and the later one passed", () => {
      const ci = { ...passed, conclusion: "FAILURE", startedAt: "2026-12-28T21:35:00Z", checkSuite: suite("CI") };
      const release = { ...passed, startedAt: "2026-12-28T21:36:00Z", checkSuite: suite("Release") };
      expect(ciState(rollup("FAILURE", gate, ci, release), ignore)).toBe("FAILURE");
    });
  });

  describe("when GitHub returned only some of the commit's runs", () => {
    test("is GitHub's rollup state", () => {
      const stale = { ...passed, conclusion: "FAILURE", startedAt: "2026-12-28T21:35:42Z" };
      const rerun = { ...passed, startedAt: "2026-12-28T21:49:03Z" };
      expect(ciState({ state: "FAILURE", contexts: { totalCount: 150, nodes: [stale, rerun] } }, [])).toBe("FAILURE");
    });
  });

  describe("with no CI at all", () => {
    test("is none", () => {
      expect(ciState(null, ignore)).toBeNull();
    });
  });
});

describe("needsRuns", () => {
  const build = { name: "build", status: "COMPLETED", conclusion: "SUCCESS" };
  const lint = { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" };
  const gate = { name: "Approval Gate", status: "COMPLETED", conclusion: "FAILURE" };
  const red = (...nodes: object[]) => ({ state: "FAILURE", contexts: { nodes } });

  describe("without each check's result", () => {
    test("is needed when the rollup is failing", () => {
      expect(needsRuns({ state: "FAILURE" }, [])).toBe(true);
    });

    test("is needed when the rollup is an error", () => {
      expect(needsRuns({ state: "ERROR" }, [])).toBe(true);
    });

    test("isn't needed when the rollup is green", () => {
      expect(needsRuns({ state: "SUCCESS" }, [])).toBe(false);
    });
  });

  describe("with each check's result", () => {
    test("is needed when a check name appears twice and one of its runs failed", () => {
      expect(needsRuns(red(build, { ...build, conclusion: "FAILURE" }), [])).toBe(true);
    });

    test("isn't needed when a check name appears twice and all its runs passed", () => {
      expect(needsRuns(red(gate, build, build), ["Approval Gate"])).toBe(false);
    });

    test("isn't needed when every check name appears once", () => {
      expect(needsRuns(red(build, lint), [])).toBe(false);
    });

    test("isn't needed when only an ignored check appears twice", () => {
      expect(needsRuns(red(gate, gate, build), ["Approval Gate"])).toBe(false);
    });

    test("isn't needed when the rollup is green", () => {
      expect(needsRuns({ state: "SUCCESS", contexts: { nodes: [build, build] } }, [])).toBe(false);
    });

    test("isn't needed when GitHub returned only some of the runs", () => {
      expect(needsRuns({ state: "FAILURE", contexts: { totalCount: 150, nodes: [build, { ...build, conclusion: "FAILURE" }] } }, [])).toBe(false);
    });
  });

  describe("with no CI at all", () => {
    test("isn't needed", () => {
      expect(needsRuns(null, [])).toBe(false);
    });
  });
});

describe("withRuns", () => {
  const stale = { name: "PR rules", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-28T21:35:42Z" };
  const rerun = { ...stale, conclusion: "SUCCESS", startedAt: "2026-12-28T21:49:03Z" };
  const fresh = { state: "FAILURE", contexts: { nodes: [stale, rerun] } };
  let pr: any;
  let asked: string[];

  beforeEach(() => {
    pr = { commits: { nodes: [{ commit: { id: "C_1", statusCheckRollup: { state: "FAILURE" } } }] } };
    asked = [];
  });

  const answer = (nodes: (object | null)[]) => async (query: string) => {
    asked.push(query);
    return JSON.stringify({ data: { nodes } });
  };

  describe("when a head commit's rollup is red", () => {
    test("asks for that commit's runs", async () => {
      await withRuns([pr], [], answer([{ id: "C_1", statusCheckRollup: fresh }]));
      expect(asked[0]).toContain('nodes(ids:["C_1"])');
    });

    test("gives the commit the rollup with each run", async () => {
      await withRuns([pr], [], answer([{ id: "C_1", statusCheckRollup: fresh }]));
      expect(pr.commits.nodes[0].commit.statusCheckRollup).toEqual(fresh);
    });

    test("makes the PR green when the failed check's rerun passed", async () => {
      await withRuns([pr], [], answer([{ id: "C_1", statusCheckRollup: fresh }]));
      expect(ciState(pr.commits.nodes[0].commit.statusCheckRollup, [])).toBe("SUCCESS");
    });
  });

  describe("when the query fails", () => {
    const fail = async (): Promise<string> => { throw new Error("gh exited 1"); };
    const gate = { name: "Approval Gate", status: "COMPLETED", conclusion: "FAILURE" };
    const push = { name: "build", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-28T21:35:00Z" };
    const pull = { ...push, conclusion: "SUCCESS", startedAt: "2026-12-28T21:36:00Z" };
    let error: typeof console.error;

    beforeEach(() => {
      error = console.error;
      console.error = () => {};
    });

    afterEach(() => {
      console.error = error;
    });

    test("keeps GitHub's rollup state", async () => {
      await withRuns([pr], [], fail);
      expect(pr.commits.nodes[0].commit.statusCheckRollup).toEqual({ state: "FAILURE" });
    });

    test("keeps the PR red when same-named runs can't be told apart", async () => {
      pr.commits.nodes[0].commit.statusCheckRollup = { state: "FAILURE", contexts: { nodes: [gate, push, pull] } };
      await withRuns([pr], ["Approval Gate"], fail);
      expect(ciState(pr.commits.nodes[0].commit.statusCheckRollup, ["Approval Gate"])).toBe("FAILURE");
    });

    test("says so", async () => {
      const said: string[] = [];
      console.error = (m: string) => said.push(m);
      await withRuns([pr], [], fail);
      expect(said[0]).toContain("couldn't read check runs");
    });
  });

  describe("with several PRs, of which one needs its runs", () => {
    let green: any;

    beforeEach(() => {
      green = { commits: { nodes: [{ commit: { id: "C_2", statusCheckRollup: { state: "SUCCESS" } } }] } };
    });

    test("asks only for that commit", async () => {
      await withRuns([green, pr], [], answer([{ id: "C_1", statusCheckRollup: fresh }]));
      expect(asked[0]).toContain('nodes(ids:["C_1"])');
    });

    test("leaves the other commits as they were", async () => {
      const before = green.commits.nodes[0].commit.statusCheckRollup;
      await withRuns([green, pr], [], answer([{ id: "C_1", statusCheckRollup: fresh }]));
      expect(green.commits.nodes[0].commit.statusCheckRollup).toBe(before);
    });
  });

  describe("when GitHub doesn't return the commit", () => {
    test("keeps the PR red when same-named runs can't be told apart", async () => {
      const gate = { name: "Approval Gate", status: "COMPLETED", conclusion: "FAILURE" };
      const push = { name: "build", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-28T21:35:00Z" };
      const pull = { ...push, conclusion: "SUCCESS", startedAt: "2026-12-28T21:36:00Z" };
      pr.commits.nodes[0].commit.statusCheckRollup = { state: "FAILURE", contexts: { nodes: [gate, push, pull] } };
      await withRuns([pr], ["Approval Gate"], answer([null]));
      expect(ciState(pr.commits.nodes[0].commit.statusCheckRollup, ["Approval Gate"])).toBe("FAILURE");
    });
  });

  describe("when no head commit needs its runs", () => {
    test("asks nothing", async () => {
      pr.commits.nodes[0].commit.statusCheckRollup = { state: "SUCCESS" };
      await withRuns([pr], [], answer([]));
      expect(asked).toEqual([]);
    });
  });
});

describe("decisionOf", () => {
  const review = (state: string, bot = false) => ({ author: bot ? "bot" : "rev", state, submittedAt: "2026-12-01T00:00:00Z", bot });

  describe("with a person's approval", () => {
    test("is approved", () => {
      expect(decisionOf([review("APPROVED")])).toBe("APPROVED");
    });
  });

  describe("with a person's approval and another's change request", () => {
    test("has changes requested", () => {
      expect(decisionOf([review("APPROVED"), review("CHANGES_REQUESTED")])).toBe("CHANGES_REQUESTED");
    });
  });

  describe("with only a bot's approval", () => {
    test("is undecided", () => {
      expect(decisionOf([review("APPROVED", true)])).toBeNull();
    });
  });

  describe("with only a bot's change request beside a person's approval", () => {
    test("is approved", () => {
      expect(decisionOf([review("APPROVED"), review("CHANGES_REQUESTED", true)])).toBe("APPROVED");
    });
  });

  describe("with no reviews", () => {
    test("is undecided", () => {
      expect(decisionOf([])).toBeNull();
    });
  });
});

describe("toPr", () => {
  const node = (over: Record<string, unknown> = {}) => ({
    number: 9, title: "T", url: "https://gh/pr/9", isDraft: false, headRefName: "b", baseRefName: "main", updatedAt: "2026-12-01T00:00:00Z",
    reviewDecision: null, mergeStateStatus: "CLEAN", isInMergeQueue: false, author: { login: "me" },
    repository: { nameWithOwner: "org/data", defaultBranchRef: { name: "main" } },
    commits: { nodes: [{ commit: { oid: "abc", committedDate: "2026-12-01T00:00:00Z", statusCheckRollup: { state: "SUCCESS" } } }] },
    latestOpinionatedReviews: { nodes: [{ author: { __typename: "User", login: "rev" }, state: "APPROVED", submittedAt: "2026-12-01T00:00:00Z" }] },
    reviewRequests: { nodes: [{ requestedReviewer: { slug: "team" } }] },
    reviewThreads: { nodes: [] },
    baseRef: { open: { totalCount: 0 }, merged: { nodes: [{ number: 7 }] } },
    ...over,
  });

  describe("when GitHub gives no review decision", () => {
    test("decides it from the reviews", () => {
      expect(toPr(node()).reviewDecision).toBe("APPROVED");
    });
  });

  describe("when GitHub gives one", () => {
    test("keeps GitHub's", () => {
      expect(toPr(node({ reviewDecision: "REVIEW_REQUIRED" })).reviewDecision).toBe("REVIEW_REQUIRED");
    });
  });

  describe("based on the branch of a PR that merged", () => {
    test("says which PR below merged", () => {
      expect(toPr(node({ baseRefName: "old-stack" })).belowMerged).toBe(7);
    });
  });

  describe("based on a branch with an open PR", () => {
    test("isn't marked", () => {
      expect(toPr(node({ baseRefName: "old-stack", baseRef: { open: { totalCount: 1 }, merged: { nodes: [] } } })).belowMerged).toBeUndefined();
    });
  });

  describe("based on a branch whose PR closed without merging", () => {
    test("isn't marked", () => {
      expect(toPr(node({ baseRefName: "old-stack", baseRef: { open: { totalCount: 0 }, merged: { nodes: [] } } })).belowMerged).toBeUndefined();
    });
  });

  describe("based on the default branch", () => {
    test("isn't marked", () => {
      expect(toPr(node()).belowMerged).toBeUndefined();
    });
  });
});

describe("toPr comments", () => {
  const user = (login: string) => ({ __typename: "User", login });
  const node = (over: Record<string, unknown> = {}) => ({
    number: 9, title: "T", url: "https://gh/pr/9", isDraft: false, headRefName: "b", baseRefName: "main", updatedAt: "2026-12-01T00:00:00Z",
    reviewDecision: null, mergeStateStatus: "CLEAN", isInMergeQueue: false, author: { login: "me" },
    repository: { nameWithOwner: "acme/app", defaultBranchRef: { name: "main" } },
    commits: { nodes: [{ commit: { oid: "abc", committedDate: "2026-12-01T00:00:00Z", statusCheckRollup: { state: "SUCCESS" } } }] },
    latestOpinionatedReviews: { nodes: [] },
    latestReviews: { nodes: [] },
    reviews: { nodes: [] },
    comments: { nodes: [] },
    reviewRequests: { nodes: [] },
    reviewThreads: { nodes: [] },
    ...over,
  });
  let comments: PullRequest["comments"];

  describe("with a reviewer's comment-only review", () => {
    beforeEach(() => {
      comments = toPr(node({ latestReviews: { nodes: [{ author: user("sam-lee"), state: "COMMENTED", submittedAt: "2026-12-01T10:00:00Z" }] } })).comments;
    });

    test("keeps it as their comment", () => {
      expect(comments).toEqual([{ author: "sam-lee", at: "2026-12-01T10:00:00Z", bot: false }]);
    });
  });

  describe("with the author's reply in a thread, which only the latest few reviews hold", () => {
    beforeEach(() => {
      comments = toPr(node({ reviews: { nodes: [{ author: user("me"), state: "COMMENTED", submittedAt: "2026-12-01T11:00:00Z" }] } })).comments;
    });

    test("keeps it as the author's comment", () => {
      expect(comments).toEqual([{ author: "me", at: "2026-12-01T11:00:00Z", bot: false }]);
    });
  });

  describe("with a conversation comment", () => {
    beforeEach(() => {
      comments = toPr(node({ comments: { nodes: [{ author: user("sam-lee"), createdAt: "2026-12-01T12:00:00Z" }] } })).comments;
    });

    test("keeps it at the time it was written", () => {
      expect(comments).toEqual([{ author: "sam-lee", at: "2026-12-01T12:00:00Z", bot: false }]);
    });
  });

  describe("with a bot's comment", () => {
    beforeEach(() => {
      comments = toPr(node({ comments: { nodes: [{ author: { __typename: "Bot", login: "coderabbitai" }, createdAt: "2026-12-01T12:00:00Z" }] } })).comments;
    });

    test("flags it as a bot's", () => {
      expect(comments?.[0]?.bot).toBe(true);
    });
  });

  describe("with an approval", () => {
    beforeEach(() => {
      comments = toPr(node({ latestReviews: { nodes: [{ author: user("sam-lee"), state: "APPROVED", submittedAt: "2026-12-01T10:00:00Z" }] } })).comments;
    });

    test("leaves it out", () => {
      expect(comments).toEqual([]);
    });
  });

  describe("with the same review among the latest per reviewer and the latest few", () => {
    beforeEach(() => {
      const review = { author: user("sam-lee"), state: "COMMENTED", submittedAt: "2026-12-01T10:00:00Z" };
      comments = toPr(node({ latestReviews: { nodes: [review] }, reviews: { nodes: [review] } })).comments;
    });

    test("keeps it once", () => {
      expect(comments).toHaveLength(1);
    });
  });

  describe("with a comment from a deleted account", () => {
    beforeEach(() => {
      comments = toPr(node({ comments: { nodes: [{ author: null, createdAt: "2026-12-01T12:00:00Z" }] } })).comments;
    });

    test("leaves it out", () => {
      expect(comments).toEqual([]);
    });
  });

  describe("with comments from several places", () => {
    beforeEach(() => {
      comments = toPr(node({
        latestReviews: { nodes: [{ author: user("sam-lee"), state: "COMMENTED", submittedAt: "2026-12-01T12:00:00Z" }] },
        comments: { nodes: [{ author: user("me"), createdAt: "2026-12-01T11:00:00Z" }] },
      })).comments;
    });

    test("orders them oldest first", () => {
      expect(comments?.map((c) => c.author)).toEqual(["me", "sam-lee"]);
    });
  });

  describe("when GitHub wasn't asked for comments", () => {
    beforeEach(() => {
      comments = toPr(node({ latestReviews: undefined, reviews: undefined, comments: undefined })).comments;
    });

    test("has none", () => {
      expect(comments).toBeUndefined();
    });
  });
});

describe("retarget", () => {
  let calls: string[][];

  beforeEach(async () => {
    calls = [];
    await retarget(pr, "main", { api: async (args) => (calls.push(args), "{}") });
  });

  test("changes the PR's base on GitHub", () => {
    expect(calls).toEqual([["-X", "PATCH", "repos/acme/app/pulls/7", "-f", "base=main"]]);
  });
});
