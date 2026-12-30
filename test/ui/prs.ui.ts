// The Your PRs list in a real browser: the dashboard page served by the real routes, fed a snapshot the real
// engine built from stub PRs and sessions. Run with `bun run test:ui` (needs `bunx playwright install chromium` once).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import type { PullRequest, Session, Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.parse("2026-12-01T12:00:00Z");

const pr = (number: number, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "org/data", number, title: `PR ${number}`, url: `https://gh/org/data/pull/${number}`, branch: `ABC-${number}-thing`,
  base: "main", defaultBranch: "main", draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN",
  updatedAt: "2026-11-30T00:00:00Z", author: "me", reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"],
  ...over,
});
const approved = (number: number, over: Partial<PullRequest> = {}) => pr(number, { reviewDecision: "APPROVED", requestedReviewers: [], ...over });
const agent = (itemKey: string, over: Partial<Session> = {}): Session => ({
  workspaceRef: `WS-${itemKey}`, surfaceId: `SF-${itemKey}`, title: "Agent", cwd: "/w", waiting: false, source: "hook",
  updatedAt: new Date(NOW).toISOString(), itemKey, ...over,
});

interface Setup {
  prs: PullRequest[];
  sessions?: Session[];
  canMerge?: boolean;
  canRerun?: boolean;
  canRetarget?: boolean;
  playbookKinds?: string[];
}

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
let calls: unknown[][];

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  await page?.close();
  server?.stop(true);
  server = undefined;
});

/** Serves the dashboard for these PRs and opens it, ready once the Your PRs list has rendered. */
async function open(s: Setup) {
  calls = [];
  const { items, needs, myPrs } = buildSnapshot({
    worktrees: [], myPrs: s.prs, reviewRequests: [], tickets: [], sessions: s.sessions ?? [],
    keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  const snapshot: Snapshot = {
    schemaVersion: 4, generatedAt: new Date(NOW).toISOString(), items, reviewRequests: [], needs, myPrs, sessions: s.sessions ?? [], features: [], errors: [],
  };
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: s.playbookKinds ?? ["waiting", "ci", "merge", "changes"],
    go: async (target, opts) => (calls.push(["go", target, opts]), { ok: true, dryRun: false, itemKey: "x", need: { kind: "ci", detail: "", priority: 1 }, action: "open-url" }),
    sessions: { adapter, ctx: { now: NOW, env: {} }, label: "sessions (stub)" },
    openUrl: async (url) => void calls.push(["open", url]),
    runOpen: async (line) => void calls.push(["run", line]),
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    ...(s.canMerge !== false && { mergePr: async (p: PullRequest) => (calls.push(["merge", p.number]), { ok: true as const, outcome: "merged" as const }) }),
    ...(s.canRetarget !== false && { retargetPr: async (p: PullRequest) => (calls.push(["retarget", p.number]), { ok: true as const, base: "main" }) }),
    ...(s.canRerun !== false && { rerunCi: async (p: PullRequest) => (calls.push(["rerun", p.number]), { ok: true as const, runs: 1 }) }),
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await page.locator("#prs .tile").first().waitFor();
}

const row = (n: number): Locator => page.locator("#prs .tile").filter({ has: page.locator(".key", { hasText: new RegExp(`^#${n}$`) }) });
const chip = (n: number, text: string | RegExp) => row(n).locator(".row-chip", { hasText: text });
const order = () => page.locator("#prs .tile .key").allTextContents();
const classes = async (n: number) => (await row(n).getAttribute("class"))?.split(/\s+/) ?? [];

describe("Your PRs rows", () => {
  describe("a PR waiting on reviewers, with no agent", () => {
    beforeEach(() => open({ prs: [pr(1)] }));

    test("says THEM", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("THEM");
    });

    test("offers to start an agent", async () => {
      expect(await chip(1, "▶ Agent").count()).toBe(1);
    });

    test("offers no merge", async () => {
      expect(await chip(1, "Squash").count()).toBe(0);
    });

    test("is neither ready nor failing", async () => {
      expect((await classes(1)).filter((c) => ["ready", "failing", "queued"].includes(c))).toEqual([]);
    });
  });

  describe("starting an agent from a row", () => {
    beforeEach(async () => {
      await open({ prs: [pr(1)] });
      await chip(1, "▶ Agent").click();
      await page.waitForFunction(() => document.querySelector("#toast")?.textContent !== "Finding its agent…");
    });

    test("goes to the PR's agent", () => {
      expect(calls).toContainEqual(["go", "pr:1", { session: true, forceNew: false }]);
    });
  });

  describe("a PR whose need has no playbook", () => {
    beforeEach(() => open({ prs: [pr(1)], playbookKinds: ["ci"] }));

    test("offers no agent", async () => {
      expect(await row(1).locator(".row-chip").count()).toBe(0);
    });
  });

  describe("a PR with an agent on it", () => {
    beforeEach(() => open({ prs: [pr(1)], sessions: [agent("ABC-1")] }));

    test("shows its agent", async () => {
      expect(await chip(1, /^Agent/).count()).toBe(1);
    });

    test("offers a new agent beside it", async () => {
      expect(await chip(1, "+ New").count()).toBe(1);
    });

    test("doesn't offer to start one", async () => {
      expect(await chip(1, "▶ Agent").count()).toBe(0);
    });
  });

  describe("a PR whose agent is waiting on you", () => {
    beforeEach(() => open({ prs: [pr(1)], sessions: [agent("ABC-1", { waiting: true })] }));

    test("says the agent is waiting", async () => {
      expect(await chip(1, "Agent waiting").count()).toBe(1);
    });
  });

  describe("a PR whose agent is paused on a usage limit", () => {
    beforeEach(() => open({ prs: [pr(1)], sessions: [agent("ABC-1", { state: "paused", resetsAt: new Date(Date.now() + 3_600_000).toISOString() })] }));

    test("says the agent is paused", async () => {
      expect(await chip(1, "Agent paused").count()).toBe(1);
    });

    test("colours the chip paused, not waiting", async () => {
      expect(await chip(1, "Agent paused").getAttribute("class")).toBe("row-chip paused");
    });

    test("leaves the PR on its reviewers", async () => {
      expect(await classes(1)).toContain("on-them");
    });
  });

  describe("a PR with two agents", () => {
    beforeEach(() => open({ prs: [pr(1)], sessions: [agent("ABC-1"), agent("ABC-1", { surfaceId: "SF-2", workspaceRef: "WS-2" })] }));

    test("marks the agent chip as several", async () => {
      expect(await row(1).locator(".row-chip.several").count()).toBe(1);
    });
  });

  describe("an approved PR with green CI", () => {
    beforeEach(() => open({ prs: [approved(1)] }));

    test("is ready", async () => {
      expect(await classes(1)).toContain("ready");
    });

    test("says YOU", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("YOU");
    });

    test("offers squash and merge", async () => {
      expect(await chip(1, "Squash & merge").count()).toBe(1);
    });
  });

  describe("merging from a row", () => {
    beforeEach(() => open({ prs: [approved(1)] }));

    describe("after one tap", () => {
      beforeEach(() => chip(1, "Squash & merge").click());

      test("asks for a second tap", async () => {
        expect(await chip(1, "Tap again to merge").count()).toBe(1);
      });

      test("doesn't merge yet", () => {
        expect(calls.filter((c) => c[0] === "merge")).toEqual([]);
      });
    });

    describe("after two taps", () => {
      beforeEach(async () => {
        await chip(1, "Squash & merge").click();
        await chip(1, "Tap again to merge").click();
        await page.waitForFunction(() => document.querySelector("#toast")?.textContent?.startsWith("Merged"));
      });

      test("merges the PR", () => {
        expect(calls).toContainEqual(["merge", 1]);
      });
    });
  });

  describe("an approved, green PR when the server can't merge", () => {
    beforeEach(() => open({ prs: [approved(1)], canMerge: false }));

    test("offers no merge", async () => {
      expect(await chip(1, "Squash").count()).toBe(0);
    });
  });

  describe("a PR with failing CI", () => {
    beforeEach(() => open({ prs: [pr(1, { ci: "FAILURE" })] }));

    test("is failing", async () => {
      expect(await classes(1)).toContain("failing");
    });

    test("says CI failing", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toContain("CI failing");
    });

    test("offers a rerun", async () => {
      expect(await chip(1, "↻ Rerun failed").count()).toBe(1);
    });
  });

  describe("rerunning a PR's failed CI", () => {
    beforeEach(async () => {
      await open({ prs: [pr(1, { ci: "FAILURE" })] });
      await chip(1, "↻ Rerun failed").click();
      await page.waitForFunction(() => document.querySelector("#toast")?.textContent?.startsWith("Rerunning 1"));
    });

    test("reruns that PR's CI", () => {
      expect(calls).toContainEqual(["rerun", 1]);
    });

    test("shows the rerun as under way", async () => {
      expect(await chip(1, "Rerunning…").count()).toBe(1);
    });
  });

  describe("a PR with failing CI when the server can't rerun", () => {
    beforeEach(() => open({ prs: [pr(1, { ci: "FAILURE" })], canRerun: false }));

    test("offers no rerun", async () => {
      expect(await chip(1, "Rerun").count()).toBe(0);
    });
  });

  describe("an approved PR with CI still running", () => {
    beforeEach(() => open({ prs: [approved(1, { ci: "PENDING" })] }));

    test("says CI running", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toContain("CI running");
    });

    test("is neither ready nor failing", async () => {
      expect((await classes(1)).filter((c) => ["ready", "failing"].includes(c))).toEqual([]);
    });
  });

  describe("a draft PR", () => {
    beforeEach(() => open({ prs: [pr(1, { draft: true })] }));

    test("is tagged DRAFT", async () => {
      expect(await row(1).locator(".draft").textContent()).toBe("DRAFT");
    });
  });

  describe("a PR with changes requested", () => {
    beforeEach(() => open({ prs: [pr(1, { reviewDecision: "CHANGES_REQUESTED", reviews: [{ author: "rev", state: "CHANGES_REQUESTED", submittedAt: "2026-11-30T00:00:00Z" }] })] }));

    test("says YOU", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("YOU");
    });

    test("says who asked", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toContain("changes requested by rev");
    });
  });

  describe("a PR a reviewer commented on since your last push", () => {
    beforeEach(() => open({ prs: [pr(1, { requestedReviewers: [], comments: [{ author: "sam-lee", at: "2026-11-30T00:00:00Z" }] })] }));

    test("says YOU", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("YOU");
    });

    test("says who commented", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toBe("sam-lee commented, reply");
    });
  });

  describe("a PR whose reviewer you've replied to", () => {
    const comments = [{ author: "sam-lee", at: "2026-11-30T00:00:00Z" }, { author: "me", at: "2026-11-30T01:00:00Z" }];
    beforeEach(() => open({ prs: [pr(1, { requestedReviewers: [], comments })] }));

    test("says THEM", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("THEM");
    });

    test("says who it's waiting on", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toBe("waiting on sam-lee after your reply");
    });
  });

  describe("a PR with open review threads", () => {
    beforeEach(() => open({ prs: [pr(1, { openThreads: 2 })] }));

    test("is marked as having threads", async () => {
      expect(await classes(1)).toContain("threads");
    });
  });

  describe("a stack of two PRs", () => {
    beforeEach(() => open({ prs: [pr(2, { base: "ABC-1-thing" }), pr(1)] }));

    test("lists the bottom first", async () => {
      expect(await order()).toEqual(["#1", "#2"]);
    });

    test("labels the bottom as the stack", async () => {
      expect(await row(1).locator(".stack").textContent()).toBe("Stack of 2");
    });

    test("labels the top with what it's on", async () => {
      expect(await row(2).locator(".stack").textContent()).toBe("↳ on #1");
    });
  });

  describe("an approved PR with merge conflicts", () => {
    beforeEach(() => open({ prs: [approved(1, { mergeState: "DIRTY" })] }));

    test("says it has merge conflicts", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toBe("approved · has merge conflicts");
    });

    test("stands out as conflicting", async () => {
      expect(await classes(1)).toContain("conflicts");
    });

    test("offers no merge", async () => {
      expect(await chip(1, "Squash").count()).toBe(0);
    });

    test("has a CONFLICTS tile in Needs you", async () => {
      expect(await page.locator("#needs .badge", { hasText: "CONFLICTS" }).count()).toBe(1);
    });
  });

  describe("an approved PR whose stack below has merged", () => {
    beforeEach(() => open({ prs: [approved(1, { base: "old-stack", belowMerged: 7 })] }));

    test("says to retarget it", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toBe("#7 below it merged · retarget to main");
    });

    test("says YOU", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("YOU");
    });

    test("offers to retarget it", async () => {
      expect(await chip(1, "↪ Retarget to main").count()).toBe(1);
    });

    test("offers no merge", async () => {
      expect(await chip(1, "Squash").count()).toBe(0);
    });

    test("is in Needs you", async () => {
      expect(await page.locator("#needs").textContent()).toContain("retarget to main");
    });
  });

  describe("retargeting from a row", () => {
    beforeEach(() => open({ prs: [approved(1, { base: "old-stack", belowMerged: 7 })] }));

    describe("after one tap", () => {
      beforeEach(() => chip(1, "↪ Retarget to main").click());

      test("asks for a second tap", async () => {
        expect(await chip(1, "Tap again to retarget").count()).toBe(1);
      });

      test("doesn't retarget yet", () => {
        expect(calls.filter((c) => c[0] === "retarget")).toEqual([]);
      });
    });

    describe("after two taps", () => {
      beforeEach(async () => {
        await chip(1, "↪ Retarget to main").click();
        await chip(1, "Tap again to retarget").click();
        await page.waitForFunction(() => document.querySelector("#toast")?.textContent?.includes("now merges into"));
      });

      test("retargets the PR", () => {
        expect(calls).toContainEqual(["retarget", 1]);
      });

      test("says where it merges now", async () => {
        expect(await chip(1, "Into main").count()).toBe(1);
      });
    });
  });

  describe("a PR stacked on another of yours that's still open", () => {
    beforeEach(() => open({ prs: [pr(2, { base: "ABC-1-thing" }), pr(1)] }));

    test("offers no retarget", async () => {
      expect(await chip(2, "Retarget").count()).toBe(0);
    });
  });

  describe("a PR whose stack below has merged, when the server can't retarget", () => {
    beforeEach(() => open({ prs: [approved(1, { base: "old-stack", belowMerged: 7 })], canRetarget: false }));

    test("offers no retarget", async () => {
      expect(await chip(1, "Retarget").count()).toBe(0);
    });
  });

  describe("a PR in the merge queue, with CI failing", () => {
    beforeEach(() => open({ prs: [approved(1, { inMergeQueue: true, ci: "FAILURE" }), pr(2)] }));

    test("says QUEUED", async () => {
      expect(await row(1).locator(".badge").textContent()).toBe("QUEUED");
    });

    test("says it's in the merge queue", async () => {
      expect(await row(1).locator(".pr-status").textContent()).toBe("in the merge queue");
    });

    test("looks done", async () => {
      expect(await classes(1)).toContain("queued");
    });

    test("isn't shown as failing", async () => {
      expect(await classes(1)).not.toContain("failing");
    });

    test("offers no chips at all", async () => {
      expect(await row(1).locator(".row-chip").count()).toBe(0);
    });

    test("sits below the PR waiting on reviewers", async () => {
      expect(await order()).toEqual(["#2", "#1"]);
    });

    test("isn't in Needs you", async () => {
      expect(await page.locator("#needs").textContent()).not.toContain("CI failing");
    });
  });

  describe("a PR in the merge queue with an agent on it", () => {
    beforeEach(() => open({ prs: [approved(1, { inMergeQueue: true })], sessions: [agent("ABC-1")] }));

    test("still shows its agent", async () => {
      expect(await chip(1, /^Agent/).count()).toBe(1);
    });

    test("offers no new agent", async () => {
      expect(await chip(1, "+ New").count()).toBe(0);
    });
  });
});
