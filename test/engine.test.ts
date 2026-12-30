import { beforeEach, describe, expect, test } from "bun:test";
import { blockingChanges, reviewRequestNeed, buildSnapshot, groupStacks, mergeBlocker, myPrStatus, deriveStage, keyFor } from "../src/engine";
import type { MyPrStatus, PullRequest, RawInputs, Worktree } from "../src/types";

const PATTERN = /^(?:[\w-]+\/)?([A-Z][A-Z0-9]+-\d+)/;
const NOW = Date.parse("2026-11-30T12:00:00Z");
const DAY = 86_400_000;

const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "org/data", number: 1, title: "A PR", url: "https://gh/pr/1", branch: "DEV-1-thing",
  draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", updatedAt: "2026-11-30T00:00:00Z", author: "me",
  reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"],
  ...over,
});
const wt = (over: Partial<Worktree> = {}): Worktree => ({
  repo: "data", path: "/wt/DEV-1-thing", branch: "DEV-1-thing", lastCommitAt: NOW, ...over,
});
const inputs = (over: Partial<RawInputs> = {}): RawInputs => ({
  worktrees: [], myPrs: [], reviewRequests: [], tickets: [], sessions: [],
  keyPattern: PATTERN, now: NOW, staleAfterMs: 2 * DAY, ...over,
});

describe("keyFor", () => {
  describe("when the branch starts with a ticket key", () => {
    test("returns the key as a ticket", () => {
      expect(keyFor("ABC-707-p4-flat-controllers", PATTERN)).toEqual({ key: "ABC-707", kind: "ticket" });
    });
  });

  describe("when the key follows a prefix and slash", () => {
    test("returns the key after the slash", () => {
      expect(keyFor("ABC-123/some-feature", PATTERN).key).toBe("ABC-123");
    });
  });

  describe("when the branch has no ticket key", () => {
    test("returns the branch name as an ad-hoc key", () => {
      expect(keyFor("ai/work-orchestration", PATTERN)).toEqual({ key: "ai/work-orchestration", kind: "adhoc" });
    });
  });
});

describe("deriveStage", () => {
  describe("with no PRs and no worktrees", () => {
    test("is ready", () => {
      expect(deriveStage({ prs: [], worktrees: [] })).toBe("ready");
    });
  });

  describe("with a worktree and no PR", () => {
    test("is building", () => {
      expect(deriveStage({ prs: [], worktrees: [wt()] })).toBe("building");
    });
  });

  describe("with only draft PRs", () => {
    test("is pr-draft", () => {
      expect(deriveStage({ prs: [pr({ draft: true })], worktrees: [] })).toBe("pr-draft");
    });
  });

  describe("with one PR approved and one awaiting review", () => {
    test("is in-review", () => {
      const prs = [pr({ reviewDecision: "APPROVED" }), pr({ number: 2 })];
      expect(deriveStage({ prs, worktrees: [] })).toBe("in-review");
    });
  });

  describe("with any PR having changes requested", () => {
    test("is changes-requested", () => {
      const prs = [pr({ reviewDecision: "APPROVED" }), pr({ number: 2, reviewDecision: "CHANGES_REQUESTED" })];
      expect(deriveStage({ prs, worktrees: [] })).toBe("changes-requested");
    });
  });

  describe("with every PR approved", () => {
    test("is approved", () => {
      expect(deriveStage({ prs: [pr({ reviewDecision: "APPROVED" })], worktrees: [] })).toBe("approved");
    });
  });
});

describe("buildSnapshot", () => {
  describe("grouping", () => {
    let result: ReturnType<typeof buildSnapshot>;

    beforeEach(() => {
      result = buildSnapshot(inputs({
        worktrees: [wt(), wt({ repo: "core", path: "/wt/core/DEV-1-api", branch: "DEV-1-api" })],
        myPrs: [pr()],
        tickets: [{ key: "DEV-1", title: "Ticket title", status: "In Progress", statusCategory: "indeterminate", url: "u" }],
      }));
    });

    test("joins worktrees from different repos under one ticket", () => {
      expect(result.items.find((i) => i.key === "DEV-1")?.worktrees).toHaveLength(2);
    });

    test("uses the ticket title over the PR title", () => {
      expect(result.items.find((i) => i.key === "DEV-1")?.title).toBe("Ticket title");
    });
  });

  describe("sessions", () => {
    test("attaches a session to the worktree containing its cwd", () => {
      const { items } = buildSnapshot(inputs({
        worktrees: [wt()],
        sessions: [{ workspaceRef: "workspace:3", title: "t", cwd: "/wt/DEV-1-thing/src", waiting: false, source: "cmux" }],
      }));
      expect(items[0]?.sessions[0]?.workspaceRef).toBe("workspace:3");
    });

    test("raises an agent need for a waiting session outside any worktree", () => {
      const { needs } = buildSnapshot(inputs({
        sessions: [{ workspaceRef: "workspace:9", title: "Side quest", cwd: "/elsewhere", waiting: true, source: "cmux" }],
      }));
      expect(needs[0]).toMatchObject({ kind: "agent", itemKey: "Side quest" });
    });
  });

  describe("a worktree on a branch with no ticket key", () => {
    const appWt = (commits: string[]) => wt({ path: "/app/salvador", branch: "user/yoan6", commits });
    const keyOf = (r: ReturnType<typeof buildSnapshot>) => r.items.find((i) => i.worktrees.some((w) => w.path === "/app/salvador"))?.key;

    describe("whose HEAD is one of my PRs' head commit", () => {
      let result: ReturnType<typeof buildSnapshot>;

      beforeEach(() => {
        result = buildSnapshot(inputs({
          worktrees: [appWt(["H1", "P0"])],
          myPrs: [pr({ branch: "DEV-7-timescale", head: "H1" })],
          sessions: [{ workspaceRef: "", title: "user/yoan6", cwd: "/app/salvador", waiting: false, source: "hook" }],
        }));
      });

      test("joins that PR's item", () => {
        expect(keyOf(result)).toBe("DEV-7");
      });

      test("brings its agent to that item", () => {
        expect(result.items.find((i) => i.key === "DEV-7")?.sessions).toHaveLength(1);
      });

      test("leaves no item named after the branch", () => {
        expect(result.items.some((i) => i.key === "user/yoan6")).toBe(false);
      });
    });

    describe("ahead of the PR by unpushed commits", () => {
      test("still joins that PR's item", () => {
        const r = buildSnapshot(inputs({ worktrees: [appWt(["L2", "L1", "H1"])], myPrs: [pr({ branch: "DEV-7-timescale", head: "H1" })] }));
        expect(keyOf(r)).toBe("DEV-7");
      });
    });

    describe("holding the heads of two PRs, one stacked on the other", () => {
      test("joins the nearer one's item", () => {
        const r = buildSnapshot(inputs({
          worktrees: [appWt(["T1", "B1"])],
          myPrs: [pr({ number: 1, branch: "DEV-7-bottom", head: "B1" }), pr({ number: 2, branch: "DEV-8-top", head: "T1" })],
        }));
        expect(keyOf(r)).toBe("DEV-8");
      });
    });

    describe("matching no PR", () => {
      test("is its own item, named after the branch", () => {
        const r = buildSnapshot(inputs({ worktrees: [appWt(["X1"])], myPrs: [pr({ head: "H1" })] }));
        expect(keyOf(r)).toBe("user/yoan6");
      });
    });
  });

  describe("a worktree whose branch has a ticket key", () => {
    test("stays with its own ticket even when it holds another PR's head", () => {
      const r = buildSnapshot(inputs({ worktrees: [wt({ branch: "DEV-9-next", path: "/wt/DEV-9-next", commits: ["N1", "H1"] })], myPrs: [pr({ branch: "DEV-7-x", head: "H1" })] }));
      expect(r.items.find((i) => i.worktrees.length)?.key).toBe("DEV-9");
    });
  });

  describe("needs ranking", () => {
    let kinds: string[];

    beforeEach(() => {
      const { needs } = buildSnapshot(inputs({
        myPrs: [
          pr({ number: 1, branch: "DEV-1-a", reviewDecision: "APPROVED" }),
          pr({ number: 2, branch: "DEV-2-b", ci: "FAILURE" }),
          pr({
            number: 3, branch: "DEV-3-c", reviewDecision: "CHANGES_REQUESTED",
            reviews: [{ author: "rev", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z" }],
          }),
        ],
        reviewRequests: [pr({ number: 9, branch: "DEV-9-theirs", author: "teammate" })],
      }));
      kinds = needs.map((n) => n.kind);
    });

    test("orders review, changes, ci, merge", () => {
      expect(kinds).toEqual(["review", "changes", "ci", "merge"]);
    });
  });

  describe("merge readiness", () => {
    test("does not offer merge for an approved, green PR that GitHub blocks", () => {
      const { needs } = buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "BLOCKED" })] }));
      expect(needs.map((n) => n.kind)).not.toContain("merge");
    });

    describe("for a PR with merge conflicts", () => {
      const kinds = (over: Partial<PullRequest>) => buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "APPROVED", mergeState: "DIRTY", ...over })] })).needs.map((n) => n.kind);

      test("asks you to resolve them", () => {
        expect(kinds({})).toContain("conflicts");
      });

      test("does not offer merge", () => {
        expect(kinds({})).not.toContain("merge");
      });

      test("leaves one in the merge queue to the queue", () => {
        expect(kinds({ inMergeQueue: true })).not.toContain("conflicts");
      });

      test("asks for a retarget first when the PR below has merged", () => {
        expect(kinds({ base: "old-stack", defaultBranch: "main", belowMerged: 7 })).toEqual(["retarget"]);
      });
    });

    describe("for a PR whose stack below has merged", () => {
      let kinds: string[];

      beforeEach(() => {
        const orphan = pr({ reviewDecision: "APPROVED", base: "old-stack", defaultBranch: "main", belowMerged: 7 });
        kinds = buildSnapshot(inputs({ myPrs: [orphan] })).needs.map((n) => n.kind);
      });

      test("asks you to retarget it", () => {
        expect(kinds).toContain("retarget");
      });

      test("does not offer merge", () => {
        expect(kinds).not.toContain("merge");
      });
    });

    test("does not offer merge for a PR already in the merge queue", () => {
      const { needs } = buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "APPROVED", ci: "SUCCESS", inMergeQueue: true })] }));
      expect(needs.map((n) => n.kind)).not.toContain("merge");
    });

    test("does not raise CI failing for a PR in the merge queue", () => {
      const { needs } = buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "APPROVED", ci: "FAILURE", inMergeQueue: true })] }));
      expect(needs.map((n) => n.kind)).not.toContain("ci");
    });

    test("does not offer merge for an approved PR with failing CI", () => {
      const { needs } = buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "APPROVED", ci: "FAILURE" })] }));
      expect(needs.map((n) => n.kind)).not.toContain("merge");
    });
  });

  describe("staleness", () => {
    const ticket = { key: "DEV-1", title: "T", status: "In Progress", statusCategory: "indeterminate", url: "u" };

    test("flags an in-progress ticket whose worktree has no commits past the threshold", () => {
      const { needs } = buildSnapshot(inputs({ tickets: [ticket], worktrees: [wt({ lastCommitAt: NOW - 3 * DAY })] }));
      expect(needs[0]?.kind).toBe("stale");
    });

    test("ignores an old worktree whose ticket is not in progress", () => {
      const { needs } = buildSnapshot(inputs({
        tickets: [{ ...ticket, statusCategory: "new" }],
        worktrees: [wt({ lastCommitAt: NOW - 3 * DAY })],
      }));
      expect(needs).toHaveLength(0);
    });
  });
});

describe("need links", () => {
  const BROWSE = "https://jira.example/browse";

  describe("for my PR with a fetched ticket", () => {
    let need: ReturnType<typeof buildSnapshot>["needs"][number] | undefined;

    beforeEach(() => {
      need = buildSnapshot(inputs({
        browseUrl: BROWSE,
        myPrs: [pr({ ci: "FAILURE" })],
        tickets: [{ key: "DEV-1", title: "T", status: "In Progress", statusCategory: "indeterminate", url: "https://jira.example/browse/DEV-1" }],
      })).needs[0];
    });

    test("links the PR", () => {
      expect(need?.links.pr).toBe("https://gh/pr/1");
    });

    test("links the ticket", () => {
      expect(need?.links.ticket).toBe("https://jira.example/browse/DEV-1");
    });
  });

  describe("for a review request whose ticket was not fetched", () => {
    test("builds the ticket link from the browse URL", () => {
      const { needs } = buildSnapshot(inputs({ browseUrl: BROWSE, reviewRequests: [pr({ branch: "XYZ-9-x" })] }));
      expect(needs[0]?.links.ticket).toBe("https://jira.example/browse/XYZ-9");
    });
  });

  describe("for an ad-hoc branch", () => {
    test("has no ticket link", () => {
      const { needs } = buildSnapshot(inputs({ browseUrl: BROWSE, myPrs: [pr({ branch: "ai/thing", ci: "FAILURE" })] }));
      expect(needs[0]?.links.ticket).toBeUndefined();
    });
  });
});

describe("review requests on already-approved PRs", () => {
  let needs: ReturnType<typeof buildSnapshot>["needs"];

  beforeEach(() => {
    needs = buildSnapshot(inputs({
      myPrs: [pr({ number: 1, branch: "DEV-1-a", reviewDecision: "APPROVED" })],
      reviewRequests: [
        pr({ number: 8, branch: "DEV-8-approved", reviewDecision: "APPROVED", author: "teammate" }),
        pr({ number: 9, branch: "DEV-9-open", author: "teammate" }),
      ],
    })).needs;
  });

  test("flags them as review-approved", () => {
    expect(needs.find((n) => n.itemKey === "DEV-8")?.kind).toBe("review-approved");
  });

  test("ranks them after my merge-ready PRs", () => {
    expect(needs.map((n) => n.itemKey)).toEqual(["DEV-9", "DEV-1", "DEV-8"]);
  });
});

describe("blockingChanges", () => {
  const changes = (submittedAt: string) => ({ author: "rev", state: "CHANGES_REQUESTED", submittedAt });

  describe("when changes were requested after the last commit", () => {
    test("names the reviewer as blocking", () => {
      expect(blockingChanges(pr({ reviews: [changes("2026-11-30T00:00:00Z")] }))).toEqual(["rev"]);
    });
  });

  describe("when the author pushed after the request", () => {
    test("has no blockers", () => {
      expect(blockingChanges(pr({ reviews: [changes("2026-11-28T00:00:00Z")] }))).toEqual([]);
    });
  });

  describe("when the only opinion is an approval", () => {
    test("has no blockers", () => {
      const approval = { author: "rev", state: "APPROVED", submittedAt: "2026-11-30T00:00:00Z" };
      expect(blockingChanges(pr({ reviews: [approval] }))).toEqual([]);
    });
  });
});

describe("review requests with mixed reviews", () => {
  const approval = { author: "a", state: "APPROVED", submittedAt: "2026-11-27T00:00:00Z" };
  const changesAfterCommit = { author: "c", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z" };
  const changesBeforeCommit = { ...changesAfterCommit, submittedAt: "2026-11-28T00:00:00Z" };
  const reviewNeed = (reviews: PullRequest["reviews"]) =>
    buildSnapshot(inputs({ reviewRequests: [pr({ reviewDecision: "CHANGES_REQUESTED", reviews, author: "teammate" })] })).needs[0];

  describe("approved by one reviewer, changes requested by another, author not pushed since", () => {
    test("is waiting on the author", () => {
      expect(reviewNeed([approval, changesAfterCommit])?.kind).toBe("review-blocked");
    });

    test("ranks below merge-ready work", () => {
      expect(reviewNeed([approval, changesAfterCommit])?.priority).toBeGreaterThan(5);
    });
  });

  describe("author pushed after the changes request", () => {
    test("is already approved, so my review is optional", () => {
      expect(reviewNeed([approval, changesBeforeCommit])).toMatchObject({ kind: "review-approved", priority: 5.5 });
    });
  });
});

describe("my PR after I pushed fixes for requested changes", () => {
  test("no longer asks me to make changes", () => {
    const reviews = [{ author: "rev", state: "CHANGES_REQUESTED", submittedAt: "2026-11-28T00:00:00Z" }];
    const { needs } = buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "CHANGES_REQUESTED", reviews })] }));
    expect(needs.map((n) => n.kind)).not.toContain("changes");
  });
});

describe("myPrStatus", () => {
  describe("awaiting a first review", () => {
    test("is waiting on reviewers and names them", () => {
      expect(myPrStatus("DEV-1", pr())).toMatchObject({ waitingOn: "reviewers", status: "review pending from rev" });
    });

    test("counts the wait from the last commit", () => {
      expect(myPrStatus("DEV-1", pr()).since).toBe("2026-11-29T00:00:00Z");
    });
  });

  describe("with no reviewer requested and no reviews", () => {
    test("is my move to assign one", () => {
      expect(myPrStatus("DEV-1", pr({ requestedReviewers: [] }))).toMatchObject({ waitingOn: "me", status: "no reviewer assigned" });
    });
  });

  describe("after I pushed fixes for requested changes", () => {
    test("is a re-review waiting on reviewers", () => {
      const reviews = [{ author: "rev", state: "CHANGES_REQUESTED", submittedAt: "2026-11-28T00:00:00Z" }];
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "CHANGES_REQUESTED", reviews, requestedReviewers: [] })))
        .toMatchObject({ waitingOn: "reviewers", status: "re-review pending from rev" });
    });
  });

  describe("with failing CI and no review yet", () => {
    test("is my move to fix CI", () => {
      expect(myPrStatus("DEV-1", pr({ ci: "FAILURE" })).waitingOn).toBe("me");
    });
  });

  describe("approved with green CI", () => {
    test("is ready to merge", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED" })).status).toBe("approved, ready to merge");
    });

    test("is marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS" })).ready).toBe(true);
    });
  });

  describe("approved, but the PR it was stacked on has merged", () => {
    const orphan = () => myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", base: "old-stack", defaultBranch: "main", belowMerged: 7 }));

    test("says to retarget it", () => {
      expect(orphan().status).toBe("#7 below it merged · retarget to main");
    });

    test("is your move", () => {
      expect(orphan().waitingOn).toBe("me");
    });

    test("isn't ready", () => {
      expect(orphan().ready).toBeUndefined();
    });
  });

  describe("approved and already in the merge queue", () => {
    const queued = () => myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", inMergeQueue: true }));

    test("says it's in the merge queue", () => {
      expect(queued().status).toBe("in the merge queue");
    });

    test("is not marked ready", () => {
      expect(queued().ready).toBeUndefined();
    });

    test("is not my move", () => {
      expect(queued().waitingOn).toBe("reviewers");
    });
  });

  describe("approved in a repo with no CI", () => {
    test("is marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: null })).ready).toBe(true);
    });
  });

  describe("approved while CI is still running", () => {
    test("isn't marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "PENDING" })).ready).toBeUndefined();
    });

    test("says CI is running", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "PENDING" })).status).toBe("approved · CI running");
    });
  });

  describe("approved and green, but GitHub blocks the merge (a required check never reported)", () => {
    const blocked = () => myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "BLOCKED" }));

    test("isn't marked ready", () => {
      expect(blocked().ready).toBeUndefined();
    });

    test("says what holds it", () => {
      expect(blocked().status).toBe("approved · blocked by a required check");
    });
  });

  describe("approved and green, but GitHub blocks it for unresolved comments", () => {
    const held = (openThreads: number) => myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "BLOCKED", openThreads }));

    test("says how many to resolve", () => {
      expect(held(3).status).toBe("approved · 3 comments to resolve");
    });

    test("says one in the singular", () => {
      expect(held(1).status).toBe("approved · 1 comment to resolve");
    });
  });

  describe("approved and green, with merge conflicts", () => {
    test("says so", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "DIRTY" })).status).toBe("approved · has merge conflicts");
    });
  });

  describe("approved and green, but built on a branch other than the default (maybe a colleague's PR)", () => {
    const onOther = () => myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "CLEAN", base: "their-feature", defaultBranch: "main" }));

    test("isn't marked ready", () => {
      expect(onOther().ready).toBeUndefined();
    });

    test("says where it merges", () => {
      expect(onOther().status).toBe("approved · merges into their-feature, not main");
    });
  });

  describe("approved and green, into the default branch", () => {
    test("is marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "CLEAN", base: "main", defaultBranch: "main" })).ready).toBe(true);
    });
  });

  describe("approved and green, and GitHub would merge it", () => {
    test("is marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "CLEAN" })).ready).toBe(true);
    });
  });

  describe("approved with failing CI", () => {
    test("isn't marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "FAILURE" })).ready).toBeUndefined();
    });
  });

  describe("approved but still a draft", () => {
    test("isn't marked ready", () => {
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", draft: true })).ready).toBeUndefined();
    });
  });

  describe("approved, then changes requested since the last push", () => {
    test("isn't marked ready", () => {
      const reviews = [{ author: "rev", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z" }];
      expect(myPrStatus("DEV-1", pr({ reviewDecision: "APPROVED", ci: "SUCCESS", reviews })).ready).toBeUndefined();
    });
  });
});

describe("myPrStatus when reviewers comment without approving or asking for changes", () => {
  const PUSHED = "2026-11-29T00:00:00Z";
  const comment = (author: string, at: string, bot?: boolean) => ({ author, at, ...(bot && { bot }) });
  const talked = (comments: NonNullable<PullRequest["comments"]>, over: Partial<PullRequest> = {}) =>
    myPrStatus("DEV-1", pr({ requestedReviewers: [], lastCommitAt: PUSHED, comments, ...over }));
  let status: MyPrStatus;

  describe("a reviewer wrote a review's body after my last push", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { openThreads: 0 });
    });

    test("is my move", () => {
      expect(status.waitingOn).toBe("me");
    });

    test("names the reviewer and asks for a reply", () => {
      expect(status.status).toBe("sam-lee commented, reply");
    });

    test("counts the wait from their comment", () => {
      expect(status.since).toBe("2026-11-29T10:00:00Z");
    });
  });

  describe("a reviewer left inline threads, still unresolved, after my last push", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { openThreads: 2 });
    });

    test("asks for a reply, as for a review written in its body", () => {
      expect(status.status).toBe("sam-lee commented, reply");
    });
  });

  describe("a reviewer commented after my last reply", () => {
    beforeEach(() => {
      status = talked([comment("me", "2026-11-29T10:00:00Z"), comment("sam-lee", "2026-11-29T11:00:00Z")]);
    });

    test("is my move", () => {
      expect(status.waitingOn).toBe("me");
    });
  });

  describe("a reviewer commented again after my reply", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z"), comment("me", "2026-11-29T11:00:00Z"), comment("sam-lee", "2026-11-29T12:00:00Z")]);
    });

    test("is my move", () => {
      expect(status.waitingOn).toBe("me");
    });

    test("counts the wait from their latest comment", () => {
      expect(status.since).toBe("2026-11-29T12:00:00Z");
    });
  });

  describe("my replies listed out of order, the latest after the reviewer's comment", () => {
    beforeEach(() => {
      status = talked([comment("me", "2026-11-29T12:00:00Z"), comment("sam-lee", "2026-11-29T11:00:00Z"), comment("me", "2026-11-29T10:00:00Z")]);
    });

    test("is waiting on the reviewer", () => {
      expect(status.waitingOn).toBe("reviewers");
    });
  });

  describe("two reviewers commented since my last push", () => {
    beforeEach(() => {
      status = talked([comment("alex-kim", "2026-11-29T12:00:00Z"), comment("sam-lee", "2026-11-29T10:00:00Z")]);
    });

    test("names both, the first to comment first", () => {
      expect(status.status).toBe("sam-lee, alex-kim commented, reply");
    });

    test("counts the wait from the first comment", () => {
      expect(status.since).toBe("2026-11-29T10:00:00Z");
    });
  });

  describe("I replied after the reviewer's comment", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z"), comment("me", "2026-11-29T11:00:00Z")]);
    });

    test("is waiting on reviewers", () => {
      expect(status.waitingOn).toBe("reviewers");
    });

    test("names the reviewer and says I replied", () => {
      expect(status.status).toBe("waiting on sam-lee after your reply");
    });

    test("counts the wait from my reply", () => {
      expect(status.since).toBe("2026-11-29T11:00:00Z");
    });
  });

  describe("I pushed after the reviewer's comment", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-28T10:00:00Z")]);
    });

    test("names the reviewer and says I pushed", () => {
      expect(status.status).toBe("waiting on sam-lee after your push");
    });

    test("counts the wait from my push", () => {
      expect(status.since).toBe(PUSHED);
    });
  });

  describe("I answered a reviewer who is asked to review again", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-28T10:00:00Z")], { requestedReviewers: ["sam-lee"] });
    });

    test("is still a pending review from them", () => {
      expect(status.status).toBe("review pending from sam-lee");
    });
  });

  describe("I answered a reviewer, after pushing for another's older change request", () => {
    beforeEach(() => {
      const reviews = [{ author: "alex-kim", state: "CHANGES_REQUESTED", submittedAt: "2026-11-28T00:00:00Z" }];
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z"), comment("me", "2026-11-29T11:00:00Z")], { reviews, reviewDecision: "CHANGES_REQUESTED" });
    });

    test("is a re-review pending from who asked for changes", () => {
      expect(status.status).toBe("re-review pending from alex-kim");
    });
  });

  describe("I answered a reviewer, and only a bot has approved or asked for changes", () => {
    beforeEach(() => {
      const reviews = [{ author: "coderabbitai", state: "CHANGES_REQUESTED", submittedAt: "2026-11-28T00:00:00Z", bot: true }];
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z"), comment("me", "2026-11-29T11:00:00Z")], { reviews });
    });

    test("is waiting on the reviewer", () => {
      expect(status.status).toBe("waiting on sam-lee after your reply");
    });
  });

  describe("a reviewer commented after their own older change request, which I pushed for", () => {
    beforeEach(() => {
      const reviews = [{ author: "sam-lee", state: "CHANGES_REQUESTED", submittedAt: "2026-11-28T00:00:00Z" }];
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { reviews, reviewDecision: "CHANGES_REQUESTED" });
    });

    test("asks for a reply to the comment", () => {
      expect(status.status).toBe("sam-lee commented, reply");
    });
  });

  describe("only a bot commented after my last push", () => {
    beforeEach(() => {
      status = talked([comment("coderabbitai", "2026-11-29T10:00:00Z", true)]);
    });

    test("still has no reviewer assigned", () => {
      expect(status.status).toBe("no reviewer assigned");
    });
  });

  describe("a bot commented after I answered a reviewer", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z"), comment("me", "2026-11-29T11:00:00Z"), comment("coderabbitai", "2026-11-29T12:00:00Z", true)]);
    });

    test("is still waiting on the reviewer", () => {
      expect(status.status).toBe("waiting on sam-lee after your reply");
    });
  });

  describe("a reviewer commented, then approved, with another approval still needed", () => {
    beforeEach(() => {
      const reviews = [{ author: "sam-lee", state: "APPROVED", submittedAt: "2026-11-29T11:00:00Z" }];
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { reviews, requestedReviewers: ["alex-kim"] });
    });

    test("doesn't ask me to reply", () => {
      expect(status.status).toBe("review pending from alex-kim");
    });
  });

  describe("with an empty list of comments", () => {
    beforeEach(() => {
      status = talked([]);
    });

    test("has no reviewer assigned", () => {
      expect(status.status).toBe("no reviewer assigned");
    });
  });

  describe("a reviewer commented while CI is running", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { ci: "PENDING" });
    });

    test("says CI is running too", () => {
      expect(status.status).toBe("sam-lee commented, reply · CI running");
    });
  });

  describe("a reviewer commented, and CI is failing", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { ci: "FAILURE" });
    });

    test("asks to fix CI first", () => {
      expect(status.status).toBe("CI failing, fix before review");
    });
  });

  describe("a reviewer asked for changes since my last push, then commented", () => {
    beforeEach(() => {
      const reviews = [{ author: "alex-kim", state: "CHANGES_REQUESTED", submittedAt: "2026-11-29T09:00:00Z" }];
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { reviews, reviewDecision: "CHANGES_REQUESTED" });
    });

    test("says changes were requested", () => {
      expect(status.status).toBe("changes requested by alex-kim");
    });
  });

  describe("a draft a reviewer commented on", () => {
    beforeEach(() => {
      status = talked([comment("sam-lee", "2026-11-29T10:00:00Z")], { draft: true });
    });

    test("is still a draft", () => {
      expect(status.status).toBe("draft");
    });
  });
});

describe("mergeBlocker", () => {
  const approved = (over: Partial<PullRequest> = {}) => pr({ reviewDecision: "APPROVED", ci: "SUCCESS", ...over });

  describe("approved with green CI", () => {
    test("lets it merge", () => {
      expect(mergeBlocker(approved(), "SUCCESS")).toBeUndefined();
    });
  });

  describe("no CI result, in a repo whose base branch runs CI", () => {
    test("waits for its checks", () => {
      expect(mergeBlocker(approved({ ci: null }), "SUCCESS")).toBe("its checks haven't reported yet");
    });
  });

  describe("already in the merge queue", () => {
    test("won't merge it again", () => {
      expect(mergeBlocker(approved({ inMergeQueue: true }), "SUCCESS")).toBe("in the merge queue");
    });
  });

  describe("no CI result, in a repo that runs no CI", () => {
    test("lets it merge", () => {
      expect(mergeBlocker(approved({ ci: null }), null)).toBeUndefined();
    });
  });

  describe("CI started running since the snapshot", () => {
    test("waits for CI", () => {
      expect(mergeBlocker(approved({ ci: "PENDING" }), "SUCCESS")).toBe("CI is still running");
    });
  });

  describe("the approval was dismissed since the snapshot", () => {
    test("refuses", () => {
      expect(mergeBlocker(approved({ reviewDecision: "REVIEW_REQUIRED" }), "SUCCESS")).toBeDefined();
    });
  });
});

describe("buildSnapshot myPrs ordering", () => {
  test("puts my-move PRs before ones waiting on reviewers", () => {
    const { myPrs } = buildSnapshot(inputs({
      myPrs: [pr({ number: 1, branch: "DEV-1-a" }), pr({ number: 2, branch: "DEV-2-b", ci: "FAILURE" })],
    }));
    expect(myPrs.map((p) => p.pr.number)).toEqual([2, 1]);
  });
});

describe("reviewRequestNeed", () => {
  // Last commit: 2026-11-29. Reviews before it predate the latest code.
  const ME = "me-reviewer";
  const review = (author: string, state: string, submittedAt: string, bot = false) => ({ author, state, submittedAt, bot });
  const approvedBefore = review("alice", "APPROVED", "2026-11-28T00:00:00Z");
  const approvedAfter = review("alice", "APPROVED", "2026-11-30T00:00:00Z");
  const changesAddressed = review("carol", "CHANGES_REQUESTED", "2026-11-28T00:00:00Z");
  const changesOutstanding = review("carol", "CHANGES_REQUESTED", "2026-11-30T00:00:00Z");
  const requested = (over: Partial<PullRequest> = {}) =>
    pr({ author: "teammate", reviewDecision: "REVIEW_REQUIRED", requestedReviewers: [ME], ...over });
  const need = (over: Partial<PullRequest> = {}, required = 1) => reviewRequestNeed(requested(over), ME, required);

  describe("A: nobody has reviewed", () => {
    test("is my review, at the top", () => {
      expect(need()).toMatchObject({ kind: "review", priority: 1 });
    });

    test("adds nothing to the detail", () => {
      expect(need().detail).toBe("");
    });
  });

  describe("B: I requested changes and the author pushed since", () => {
    test("is my re-review, at the top", () => {
      const mine = review(ME, "CHANGES_REQUESTED", "2026-11-28T00:00:00Z");
      expect(need({ reviews: [mine], reviewDecision: "CHANGES_REQUESTED" })).toMatchObject({ kind: "review", priority: 1, detail: "re-review: new commits since you requested changes" });
    });
  });

  describe("C: I approved and was asked again", () => {
    test("is my re-review, even though the PR is approved", () => {
      const mine = review(ME, "APPROVED", "2026-11-28T00:00:00Z");
      expect(need({ reviews: [mine], reviewDecision: "APPROVED" })).toMatchObject({ kind: "review", detail: "re-review requested after your approval" });
    });
  });

  describe("D: someone's change request is newer than the last commit", () => {
    test("waits on the author", () => {
      expect(need({ reviews: [approvedBefore, changesOutstanding] }).kind).toBe("review-blocked");
    });
  });

  describe("D: a bot's change request is newer than the last commit", () => {
    test("also waits on the author", () => {
      expect(need({ reviews: [review("coderabbitai", "CHANGES_REQUESTED", "2026-11-30T00:00:00Z", true)] }).kind).toBe("review-blocked");
    });
  });

  describe("E: GitHub says approved", () => {
    test("is optional for me", () => {
      expect(need({ reviewDecision: "APPROVED", reviews: [approvedAfter] })).toMatchObject({ kind: "review-approved", priority: 5.5 });
    });

    test("names the approver", () => {
      expect(need({ reviewDecision: "APPROVED", reviews: [approvedAfter] }).detail).toBe("already approved by alice");
    });
  });

  describe("F: approved, and someone else's change request has been addressed", () => {
    const f = () => need({ reviewDecision: "CHANGES_REQUESTED", reviews: [approvedBefore, changesAddressed] });

    test("is optional for me despite GitHub saying changes requested", () => {
      expect(f().kind).toBe("review-approved");
    });

    test("labels an approval older than the latest commits", () => {
      expect(f().detail).toContain("alice (before the latest commits)");
    });

    test("says whose move it is", () => {
      expect(f().detail).toContain("carol to re-review new commits");
    });
  });

  describe("G: a change request was addressed and nobody has approved", () => {
    test("is my review, at the top", () => {
      expect(need({ reviewDecision: "CHANGES_REQUESTED", reviews: [changesAddressed] })).toMatchObject({ kind: "review", priority: 1, detail: "new commits since carol requested changes" });
    });
  });

  describe("H: approved, but the repo needs more approvals", () => {
    test("is my review, at the top", () => {
      expect(need({ reviews: [approvedAfter] }, 2)).toMatchObject({ kind: "review", priority: 1 });
    });

    test("says how many more are needed", () => {
      expect(need({ reviews: [approvedAfter] }, 2).detail).toBe("1 more approval needed (approved by alice)");
    });
  });

  describe("when I'm only requested through a team", () => {
    test("ranks below individual requests and agents", () => {
      expect(need({ requestedReviewers: ["@platform"] }).priority).toBeGreaterThan(4);
    });

    test("names the team", () => {
      expect(need({ requestedReviewers: ["@platform"] }).detail).toBe("via @platform");
    });
  });

  describe("without my login", () => {
    test("treats the request as individual", () => {
      expect(reviewRequestNeed(requested({ requestedReviewers: ["@platform"] }), undefined, 1).priority).toBe(1);
    });
  });
});

describe("my PR with changes requested", () => {
  const needsFor = (reviews: PullRequest["reviews"]) =>
    buildSnapshot(inputs({ myPrs: [pr({ reviewDecision: "CHANGES_REQUESTED", reviews })] })).needs.filter((n) => n.priority === 2);

  describe("only by a bot", () => {
    test("is a bot-changes need, for its own playbook", () => {
      expect(needsFor([{ author: "coderabbitai", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z", bot: true }])[0]?.kind).toBe("bot-changes");
    });

    test("ranks with human change requests", () => {
      expect(needsFor([{ author: "coderabbitai", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z", bot: true }])[0]?.priority).toBe(2);
    });
  });

  describe("by a bot and a person", () => {
    test("is a normal changes need", () => {
      expect(needsFor([
        { author: "coderabbitai", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z", bot: true },
        { author: "carol", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z" },
      ])[0]?.kind).toBe("changes");
    });
  });
});

describe("an agent waiting in a shared workspace", () => {
  test("targets its own tab", () => {
    const s = { workspaceRef: "ws-1", workspaceId: "ws-1", surfaceId: "tab-9", title: "t", cwd: "/x", waiting: true, source: "hook" };
    const { needs } = buildSnapshot(inputs({ sessions: [s] }));
    expect(needs[0]?.target).toMatchObject({ type: "workspace", ref: "ws-1", surface: "tab-9" });
  });
});

describe("groupStacks", () => {
  const mine = (number: number, branch: string, base: string, over: Partial<MyPrStatus> = {}): MyPrStatus => ({
    itemKey: branch, pr: pr({ number, branch, base, url: `https://gh/pr/${number}` }), status: "review pending", waitingOn: "reviewers", since: "2026-11-29T00:00:00Z", ...over,
  });
  const numbers = (ps: MyPrStatus[]) => ps.map((p) => p.pr.number);

  describe("a PR ready to merge among others", () => {
    let out: MyPrStatus[];

    beforeEach(() => {
      out = groupStacks([
        mine(1, "a", "main", { waitingOn: "me", since: null }),
        mine(2, "b", "main"),
        mine(3, "c", "main", { waitingOn: "me", since: null, ready: true }),
      ]);
    });

    test("puts the ready one first, even before your other moves", () => {
      expect(numbers(out)).toEqual([3, 1, 2]);
    });
  });

  describe("a PR in the merge queue among others", () => {
    let out: MyPrStatus[];

    beforeEach(() => {
      out = groupStacks([
        mine(1, "a", "main", { waitingOn: "me", since: null, pr: pr({ number: 1, branch: "a", base: "main", inMergeQueue: true }) }),
        mine(2, "b", "main"),
      ]);
    });

    test("puts the queued one last, even after other people's moves", () => {
      expect(numbers(out)).toEqual([2, 1]);
    });
  });

  describe("a ready PR stacked on another of yours", () => {
    let out: MyPrStatus[];

    beforeEach(() => {
      out = groupStacks([mine(1, "a", "main"), mine(2, "b", "a", { waitingOn: "me", since: null, ready: true })]);
    });

    test("isn't ready, since it would merge into the PR below it", () => {
      expect(out.find((p) => p.pr.number === 2)?.ready).toBeUndefined();
    });
  });

  describe("a stack whose bottom PR is ready", () => {
    let out: MyPrStatus[];

    beforeEach(() => {
      out = groupStacks([
        mine(9, "lone", "main", { waitingOn: "me", since: null }),
        mine(1, "a", "main", { waitingOn: "me", since: null, ready: true }),
        mine(2, "b", "a"),
      ]);
    });

    test("keeps the bottom ready", () => {
      expect(out.find((p) => p.pr.number === 1)?.ready).toBe(true);
    });

    test("moves the whole stack to the top, still together", () => {
      expect(numbers(out)).toEqual([1, 2, 9]);
    });
  });

  describe("a stack of three and a lone PR", () => {
    let out: MyPrStatus[];

    beforeEach(() => {
      out = groupStacks([
        mine(3, "c", "b"),
        mine(9, "lone", "main", { waitingOn: "me", since: null }),
        mine(1, "a", "main"),
        mine(2, "b", "a"),
      ]);
    });

    test("keeps the stack together, bottom first", () => {
      expect(numbers(out)).toEqual([9, 1, 2, 3]);
    });

    test("says which PR each is stacked on", () => {
      expect(out.map((p) => p.stack?.on)).toEqual([undefined, undefined, 1, 2]);
    });

    test("gives each its depth in the stack", () => {
      expect(out.map((p) => p.stack?.depth)).toEqual([undefined, 0, 1, 2]);
    });

    test("gives every member the stack's size", () => {
      expect(out.slice(1).map((p) => p.stack?.size)).toEqual([3, 3, 3]);
    });

    test("leaves a lone PR unmarked", () => {
      expect(out[0]!.stack).toBeUndefined();
    });
  });

  describe("a stack whose top PR is your move", () => {
    test("moves the whole stack ahead of PRs waiting on reviewers", () => {
      const out = groupStacks([mine(5, "x", "main"), mine(1, "a", "main"), mine(2, "b", "a", { waitingOn: "me", since: null })]);
      expect(numbers(out)).toEqual([1, 2, 5]);
    });
  });

  describe("PRs in different repos with the same branch names", () => {
    test("aren't stacked", () => {
      const other = mine(2, "b", "a");
      other.pr = { ...other.pr, repo: "org/other" };
      expect(groupStacks([mine(1, "a", "main"), other]).every((p) => !p.stack)).toBe(true);
    });
  });

  describe("bases that form a cycle", () => {
    test("show each PR once", () => {
      expect(numbers(groupStacks([mine(1, "a", "b"), mine(2, "b", "a")])).sort()).toEqual([1, 2]);
    });
  });
});
