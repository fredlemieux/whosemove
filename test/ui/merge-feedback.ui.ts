// What a confirmed merge shows on its chip, in a real browser: the dashboard served by the real routes, with the page's
// call to /api/merge held until the test answers it, and the page's clock stopped, so nothing timed happens until the test
// moves it. Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Locator, type Page, type Route } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import { type PullRequest, SCHEMA_VERSION, type Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.parse("2026-12-01T12:00:00Z");
// The page's own timings, as web/app.js has them: CHECK_MS, FAILED_MS, ENDED_MS and GIVE_UP_MS.
/** How long the page shows the check before the wait. */
const CHECK = 700;
/** Past how long the page leaves a failure on the chip. */
const PAST_A_FAILURE = 4_100;
/** Past how long the page leaves any other ending on a chip whose row is still there. */
const PAST_AN_ENDING = 121_000;
/** Past how long the page waits for the server's answer. */
const PAST_GIVING_UP = 151_000;

const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/shop", number: 7, title: "Add gift wrapping to checkout", url: "https://code.test/acme/shop/pull/7", branch: "SHOP-7-gift-wrap",
  base: "main", defaultBranch: "main", draft: false, reviewDecision: "APPROVED", ci: "SUCCESS", mergeState: "CLEAN",
  updatedAt: "2026-11-30T00:00:00Z", author: "me", reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: [],
  ...over,
});

let browser: Browser;
let context: BrowserContext | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
/** Sends the dashboard the state again, as a read that changed something would. */
let push: () => void;
/** The page's calls to the action's route, each held until the test answers it. */
let held: Route[];

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
  server?.stop(true);
  server = undefined;
});

/** Serves the dashboard with one PR and opens it with its clock stopped, holding every call to `route`. */
async function open({ prs = [pr()], route = "/api/merge", reducedMotion = false }: { prs?: PullRequest[]; route?: string; reducedMotion?: boolean } = {}) {
  const { items, needs, myPrs } = buildSnapshot({
    worktrees: [], myPrs: prs, reviewRequests: [], tickets: [], sessions: [], keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  const snapshot: Snapshot = {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date(NOW).toISOString(), items, reviewRequests: [], needs, myPrs, sessions: [], features: [], errors: [],
  };
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: NOW, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    runOpen: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    // Only so the page offers the buttons: the test answers the page's calls itself.
    mergePr: async () => ({ ok: true, outcome: "merged" }),
    retargetPr: async () => ({ ok: true, base: "main" }),
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: {
      open: (ws) => {
        push = () => ws.send(JSON.stringify({ type: "state", ...state(deps) }));
        push();
      },
      message: () => {},
    },
  });
  context = await browser.newContext({ reducedMotion: reducedMotion ? "reduce" : "no-preference" });
  page = await context.newPage();
  await page.clock.install();
  held = [];
  await page.route(`**${route}`, (r) => void held.push(r));
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await page.locator("#prs .tile").first().waitFor();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

/** Each state the chip has shown since the page began noting them. */
const phases = () => page.evaluate(() => (window as unknown as { phases: string[] }).phases);
async function notePhases() {
  await page.evaluate(() => {
    const w = window as unknown as { phases: string[] };
    w.phases = [];
    new MutationObserver((changes) => {
      for (const c of changes) {
        const now = (c.target as HTMLElement).dataset.phase;
        if (now && now !== w.phases.at(-1)) w.phases.push(now);
      }
    }).observe(document.querySelector("#prs")!, { subtree: true, attributes: true, attributeFilter: ["data-phase"] });
  });
}
const chip = (): Locator => page.locator("#prs .row-chip.merge, #prs .row-chip.retarget");
const phase = () => chip().getAttribute("data-phase");
const label = () => chip().locator(".chip-label").textContent();
const inPhase = (name: string) => page.locator(`#prs .row-chip[data-phase="${name}"]`).waitFor();
const toast = () => page.locator("#toast").textContent();
/** The CSS animation running on a part of the chip's mark, or on the chip itself. */
const animation = (part?: string) => (part ? chip().locator(part).first() : chip()).evaluate((e) => getComputedStyle(e).animationName);

async function confirm() {
  await chip().click();
  await chip().click();
}
/** Both taps, then on past the check to the wait. */
async function confirmAndWait() {
  await confirm();
  await page.clock.runFor(CHECK);
  await inPhase("working");
}
/** Answers the held call, and returns once the page has taken the answer in. */
async function answer(body: object, status = 200) {
  const reply = page.waitForResponse((r) => r.request() === held[0]!.request());
  await held[0]!.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await (await reply).finished();
  // One more round trip from the page: by the time it is back, what the page does with the answer has run.
  await page.evaluate(() => fetch("/manifest.webmanifest").then((r) => r.text()));
}
/** Sends the state again and waits until the page has rebuilt the row from it. */
async function rebuildRow() {
  await chip().evaluate((e) => ((e as HTMLElement).dataset.before = "push"));
  push();
  await page.locator("#prs .row-chip:not([data-before])").waitFor();
}

describe("Merging from a row: what the chip shows", () => {
  describe("on the confirming tap", () => {
    beforeEach(async () => {
      await open();
      await confirm();
    });

    test("shows a check at once", async () => {
      expect(await phase()).toBe("check");
    });

    test("draws the check", async () => {
      expect(await animation(".tick")).toBe("mark-draw");
    });

    test("no longer says Squash & merge", async () => {
      expect(await chip().textContent()).not.toContain("Squash & merge");
    });
  });

  describe("while the merge is in flight", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
    });

    test("shows it as working", async () => {
      expect(await phase()).toBe("working");
    });

    test("says it is merging", async () => {
      expect(await label()).toBe("Merging");
    });

    test("turns a spinner", async () => {
      expect(await animation(".arc")).toBe("spin");
    });

    test("is marked as disabled", async () => {
      expect(await chip().getAttribute("aria-disabled")).toBe("true");
    });

    describe("for as long as the old button took to reset", () => {
      beforeEach(() => page.clock.runFor(5_000));

      test("doesn't go back to Squash & merge", async () => {
        expect(await chip().textContent()).not.toContain("Squash & merge");
      });

      test("still shows it as working", async () => {
        expect(await phase()).toBe("working");
      });
    });

    describe("and it is tapped again", () => {
      beforeEach(async () => {
        await chip().click();
        await chip().click();
      });

      test("doesn't ask to merge a second time", () => {
        expect(held.length).toBe(1);
      });

      test("still shows it as working", async () => {
        expect(await phase()).toBe("working");
      });
    });
  });

  describe("when a state push rebuilds the row mid-merge", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await rebuildRow();
    });

    test("keeps the chip working", async () => {
      expect(await phase()).toBe("working");
    });

    test("keeps the chip disabled", async () => {
      expect(await chip().getAttribute("aria-disabled")).toBe("true");
    });

    describe("and the merge then lands", () => {
      beforeEach(async () => {
        await answer({ ok: true, outcome: "merged" });
        await inPhase("done");
      });

      test("shows merged on the rebuilt chip", async () => {
        expect(await label()).toBe("Merged");
      });
    });
  });

  describe("when the PR merged", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await answer({ ok: true, outcome: "merged" });
      await inPhase("done");
    });

    test("says Merged", async () => {
      expect(await label()).toBe("Merged");
    });

    test("bursts", async () => {
      expect(await animation()).toBe("chip-burst");
    });

    test("fills with the done colour", async () => {
      const done = await page.evaluate(() => {
        const probe = document.createElement("i");
        probe.style.color = "var(--tone-done)";
        document.body.append(probe);
        return getComputedStyle(probe).color;
      });
      // The chip eases from its tint to the fill: read it once it has finished.
      expect(await chip().evaluate(async (e) => (await Promise.all(e.getAnimations().map((a) => a.finished)), getComputedStyle(e).backgroundColor))).toBe(done);
    });

    test("says so in a toast", async () => {
      expect(await toast()).toBe("Merged #7");
    });

    describe("and a state push rebuilds the row", () => {
      beforeEach(() => rebuildRow());

      test("still says Merged", async () => {
        expect(await label()).toBe("Merged");
      });

      test("doesn't burst again", async () => {
        expect(await animation()).toBe("none");
      });
    });
  });

  describe("when the PR joined the merge queue", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await answer({ ok: true, outcome: "queued" });
      await inPhase("queued");
    });

    test("says Queued", async () => {
      expect(await label()).toBe("Queued");
    });

    test("doesn't burst", async () => {
      expect(await animation()).toBe("none");
    });

    test("stays disabled", async () => {
      expect(await chip().getAttribute("aria-disabled")).toBe("true");
    });

    test("says so in a toast", async () => {
      expect(await toast()).toBe("#7 joined the merge queue");
    });

    describe("and the PR is still there to merge two minutes on", () => {
      beforeEach(() => page.clock.runFor(PAST_AN_ENDING));

      test("offers Squash & merge again", async () => {
        expect(await chip().textContent()).toBe("Squash & merge");
      });
    });
  });

  describe("when GitHub is still merging", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await answer({ ok: true, outcome: "pending" });
      await inPhase("pending");
    });

    test("says Still merging", async () => {
      expect(await label()).toBe("Still merging");
    });

    test("keeps the spinner turning", async () => {
      expect(await animation(".arc")).toBe("spin");
    });

    test("hints that the row goes when it lands", async () => {
      expect(await chip().getAttribute("title")).toBe("GitHub is still merging #7: this row goes when it lands");
    });

    describe("and the PR is still there to merge two minutes on", () => {
      beforeEach(() => page.clock.runFor(PAST_AN_ENDING));

      test("offers Squash & merge again", async () => {
        expect(await chip().textContent()).toBe("Squash & merge");
      });
    });
  });

  describe("when the server says it couldn't merge", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await answer({ ok: false, error: "Not merged: the base branch moved" }, 409);
      await inPhase("failed");
    });

    test("says it couldn't merge", async () => {
      expect(await label()).toBe("Couldn't merge");
    });

    test("shakes", async () => {
      expect(await animation()).toBe("chip-shake");
    });

    test("carries the reason on the chip", async () => {
      expect(await chip().getAttribute("title")).toBe("Not merged: the base branch moved");
    });

    test("gives the reason in a toast", async () => {
      expect(await toast()).toBe("Not merged: the base branch moved");
    });

    describe("once the failure has been shown", () => {
      beforeEach(() => page.clock.runFor(PAST_A_FAILURE));

      test("offers Squash & merge again", async () => {
        expect(await chip().textContent()).toBe("Squash & merge");
      });

      test("is no longer disabled", async () => {
        expect(await chip().getAttribute("aria-disabled")).toBeNull();
      });
    });
  });

  describe("when the server can't be reached", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await held[0]!.abort();
      await inPhase("failed");
    });

    test("says it couldn't merge", async () => {
      expect(await label()).toBe("Couldn't merge");
    });

    test("says the server couldn't be reached", async () => {
      expect(await chip().getAttribute("title")).toBe("Couldn't reach the server");
    });
  });

  describe("when the server never answers", () => {
    beforeEach(async () => {
      await open();
      await confirmAndWait();
      await page.clock.runFor(PAST_GIVING_UP);
      await inPhase("failed");
    });

    test("says the server didn't answer in time", async () => {
      expect(await chip().getAttribute("title")).toBe("The server didn't answer in time");
    });
  });

  describe("when the answer comes before the check has finished", () => {
    beforeEach(async () => {
      await open();
      await notePhases();
      await confirm();
      await answer({ ok: true, outcome: "merged" });
      await page.clock.runFor(CHECK);
      await inPhase("done");
    });

    test("goes from the check straight to merged", async () => {
      expect(await phases()).toEqual(["check", "done"]);
    });
  });

  describe("for a reader who asked for less motion", () => {
    beforeEach(() => open({ reducedMotion: true }));

    describe("on the confirming tap", () => {
      beforeEach(() => confirm());

      test("shows the check without drawing it", async () => {
        expect(await animation(".tick")).toBe("none");
      });
    });

    describe("while the merge is in flight", () => {
      beforeEach(() => confirmAndWait());

      test("shows the wait without a turning spinner", async () => {
        expect(await animation(".arc")).toBe("none");
      });
    });

    describe("when the PR merged", () => {
      beforeEach(async () => {
        await confirmAndWait();
        await answer({ ok: true, outcome: "merged" });
        await inPhase("done");
      });

      test("says Merged", async () => {
        expect(await label()).toBe("Merged");
      });

      test("doesn't burst", async () => {
        expect(await animation()).toBe("none");
      });
    });

    describe("when the server says it couldn't merge", () => {
      beforeEach(async () => {
        await confirmAndWait();
        await answer({ ok: false, error: "Not merged: the base branch moved" }, 409);
        await inPhase("failed");
      });

      test("doesn't shake", async () => {
        expect(await animation()).toBe("none");
      });
    });
  });
});

describe("Retargeting from a row: what the chip shows", () => {
  beforeEach(async () => {
    await open({ prs: [pr({ base: "old-stack", belowMerged: 3 })], route: "/api/retarget" });
    await confirmAndWait();
  });

  describe("while the retarget is in flight", () => {
    test("says it is retargeting", async () => {
      expect(await label()).toBe("Retargeting");
    });
  });

  describe("when it was retargeted", () => {
    beforeEach(async () => {
      await answer({ ok: true, base: "main" });
      await inPhase("done");
    });

    test("says where the PR merges now", async () => {
      expect(await label()).toBe("Into main");
    });
  });

  describe("when the server says it couldn't retarget", () => {
    beforeEach(async () => {
      await answer({ ok: false, error: "Not retargeted: the branch is gone" }, 409);
      await inPhase("failed");
    });

    test("says it couldn't retarget", async () => {
      expect(await label()).toBe("Couldn't retarget");
    });
  });
});
