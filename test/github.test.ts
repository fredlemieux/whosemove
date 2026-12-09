import { beforeEach, describe, expect, test } from "bun:test";
import { mergeAsync } from "../src/adapters/github";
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
