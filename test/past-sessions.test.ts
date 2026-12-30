// Matching past agent sessions to a factory's tickets: by the PRs they linked and the branches they ran on.
import { beforeEach, describe, expect, test } from "bun:test";
import type { PastSession } from "../src/adapters/types";
import { MAX_PAST_SESSIONS, pastSessionMatcher, type TicketWork } from "../src/past-sessions";

const KEY_PATTERN = /^(?:[\w-]+\/)?([A-Z][A-Z0-9]+-\d+)/;

const session = (id: string, over: Partial<PastSession> = {}): PastSession => ({
  sessionId: id, source: "claude-transcripts", project: "-w-app", branches: [], prs: [],
  startedAt: "2026-11-30T09:00:00.000Z", endedAt: "2026-11-30T10:00:00.000Z", ...over,
});
/** CHK-2, with its open PR #12 from its own branch and a worktree on it. */
const CHK_2: TicketWork = { key: "CHK-2", prs: [{ repo: "acme/app", number: 12, branch: "me/payment-form" }], worktreeBranches: ["me/payment-form"], liveIds: [] };

describe("past sessions on a ticket", () => {
  let history: PastSession[];
  const matched = (work: TicketWork = CHK_2) => pastSessionMatcher(history, { keyPattern: KEY_PATTERN, defaultBranches: ["main"] })(work);
  const ids = (work?: TicketWork) => matched(work).map((s) => s.id);

  beforeEach(() => {
    history = [];
  });

  describe("a session that linked the ticket's open PR", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["fred/havana"], prs: [{ repo: "acme/app", number: 12, branch: "fred/havana" }] })];
    });

    test("is on the ticket", () => {
      expect(ids()).toEqual(["s-1"]);
    });

    test("built it, since it's the only PR it linked", () => {
      expect(matched()[0]!.role).toBe("built");
    });
  });

  describe("a session that linked a PR of the same number in another repo", () => {
    beforeEach(() => {
      history = [session("s-1", { prs: [{ repo: "acme/other", number: 12 }] })];
    });

    test("isn't on the ticket", () => {
      expect(ids()).toEqual([]);
    });
  });

  describe("a session that ran on the ticket's PR branch", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["me/payment-form"] })];
    });

    test("is on the ticket", () => {
      expect(ids()).toEqual(["s-1"]);
    });

    test("built it", () => {
      expect(matched()[0]!.role).toBe("built");
    });
  });

  describe("a session that ran on the ticket's worktree branch, with no PR yet", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["me/spike"] })];
    });

    test("is on the ticket", () => {
      expect(ids({ ...CHK_2, prs: [], worktreeBranches: ["me/spike"] })).toEqual(["s-1"]);
    });
  });

  describe("a session that ran on a branch naming the ticket's key", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["main", "fred/CHK-2-receipt"] })];
    });

    test("is on the ticket, with no PR or worktree", () => {
      expect(ids({ ...CHK_2, prs: [], worktreeBranches: [] })).toEqual(["s-1"]);
    });

    test("isn't on another ticket", () => {
      expect(ids({ ...CHK_2, key: "CHK-20", prs: [], worktreeBranches: [] })).toEqual([]);
    });
  });

  describe("a session that only ran detached, on HEAD", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["HEAD"] })];
    });

    test("isn't on a ticket whose worktree is detached too", () => {
      expect(ids({ ...CHK_2, worktreeBranches: ["HEAD"] })).toEqual([]);
    });
  });

  describe("a session that only ran on the default branch", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["main"] })];
    });

    test("isn't on a ticket whose PR comes from it", () => {
      expect(ids({ ...CHK_2, prs: [{ repo: "acme/app", number: 12, branch: "main" }], worktreeBranches: [] })).toEqual([]);
    });
  });

  describe("a session that only ran in the ticket's folder, on another branch", () => {
    beforeEach(() => {
      history = [session("s-1", { project: "-w-payment-form", branches: ["me/something-else"] })];
    });

    test("isn't on the ticket: a folder is used again for other work", () => {
      expect(ids()).toEqual([]);
    });
  });

  describe("a session that linked the ticket's PR among others", () => {
    beforeEach(() => {
      history = [session("s-1", {
        branches: ["fred/havana"],
        prs: [{ repo: "acme/app", number: 11, branch: "fred/havana" }, { repo: "acme/app", number: 12, branch: "fred/havana" }, { repo: "acme/app", number: 13, branch: "fred/havana" }],
      })];
    });

    test("orchestrated it", () => {
      expect(matched()[0]!.role).toBe("orchestrated");
    });

    test("says how many other PRs it linked", () => {
      expect(matched()[0]!.otherPrs).toBe(2);
    });
  });

  describe("a session on the ticket's branch that also linked other PRs", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["me/payment-form"], prs: [{ repo: "acme/app", number: 12 }, { repo: "acme/app", number: 40 }] })];
    });

    test("built it", () => {
      expect(matched()[0]!.role).toBe("built");
    });
  });

  describe("once the ticket's PR has merged and left the open list", () => {
    const merged: TicketWork = { ...CHK_2, prs: [], worktreeBranches: [] };

    describe("with a session that linked it from a branch naming the key", () => {
      beforeEach(() => {
        history = [
          session("builder", { branches: ["CHK-2-payment-form"], prs: [{ repo: "acme/app", number: 12, branch: "CHK-2-payment-form" }] }),
          session("orchestrator", { branches: ["fred/havana"], prs: [{ repo: "acme/app", number: 12, branch: "fred/havana" }, { repo: "acme/app", number: 30, branch: "fred/havana" }] }),
        ];
      });

      test("still has the session that only linked it", () => {
        expect(ids(merged)).toContain("orchestrator");
      });

      test("still counts that session's other PRs", () => {
        expect(matched(merged).find((s) => s.id === "orchestrator")!.otherPrs).toBe(1);
      });
    });

    describe("with no session that linked it from a branch naming the key", () => {
      beforeEach(() => {
        history = [session("orchestrator", { branches: ["fred/havana"], prs: [{ repo: "acme/app", number: 12, branch: "fred/havana" }] })];
      });

      test("has nothing left to tie that session to it", () => {
        expect(ids(merged)).toEqual([]);
      });
    });
  });

  describe("a session that's live on the ticket", () => {
    beforeEach(() => {
      history = [session("live", { branches: ["me/payment-form"] }), session("done", { branches: ["me/payment-form"] })];
    });

    test("isn't listed again", () => {
      expect(ids({ ...CHK_2, liveIds: ["live"] })).toEqual(["done"]);
    });
  });

  describe("a session found in two folders", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["me/payment-form"] }), session("s-1", { project: "-backup", branches: ["me/payment-form"] })];
    });

    test("is listed once", () => {
      expect(ids()).toEqual(["s-1"]);
    });
  });

  describe("a session that matched both ways", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["me/payment-form"], prs: [{ repo: "acme/app", number: 12 }] })];
    });

    test("is listed once", () => {
      expect(ids()).toEqual(["s-1"]);
    });
  });

  describe("more sessions than are listed", () => {
    beforeEach(() => {
      history = Array.from({ length: MAX_PAST_SESSIONS + 5 }, (_, i) =>
        session(`s-${i}`, { branches: ["me/payment-form"], endedAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
    });

    test("lists only so many", () => {
      expect(ids()).toHaveLength(MAX_PAST_SESSIONS);
    });

    test("lists the newest first", () => {
      expect(ids().slice(0, 2)).toEqual([`s-${MAX_PAST_SESSIONS + 4}`, `s-${MAX_PAST_SESSIONS + 3}`]);
    });
  });

  describe("what the page gets", () => {
    beforeEach(() => {
      history = [session("s-1", { branches: ["me/payment-form"] })];
    });

    test("is its id, role, times and other PRs, and never its folder", () => {
      expect(matched()).toEqual([{ id: "s-1", role: "built", startedAt: "2026-11-30T09:00:00.000Z", endedAt: "2026-11-30T10:00:00.000Z", otherPrs: 0 }]);
    });
  });
});
