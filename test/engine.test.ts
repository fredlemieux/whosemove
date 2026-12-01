import { beforeEach, describe, expect, test } from "bun:test";
import { blockingChanges, buildSnapshot, myPrStatus, deriveStage, keyFor } from "../src/engine";
import type { PullRequest, RawInputs, Worktree } from "../src/types";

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
      expect(keyFor("NFW-707-p4-flat-controllers", PATTERN)).toEqual({ key: "NFW-707", kind: "ticket" });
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
    test("is a normal review, flagged as a re-review", () => {
      expect(reviewNeed([approval, changesBeforeCommit])).toMatchObject({ kind: "review", priority: 1 });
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
