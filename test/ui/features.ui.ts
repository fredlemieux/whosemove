// A feature's tab in a real browser: the dashboard page served by the real routes, fed a snapshot the real engine
// built from a stub feature and PR. Run with `bun run test:ui` (needs `bunx playwright install chromium` once).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { buildFeatures } from "../../src/features";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import { type FeatureGraph, type FeatureTicket, type PullRequest, SCHEMA_VERSION, type Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.parse("2026-12-01T12:00:00Z");

const ticket = (key: string, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://tracker/browse/${key}`, ...over,
});
const PR: PullRequest = {
  repo: "org/app", number: 12, title: "PR 12", url: "https://gh/org/app/pull/12", branch: "ABC-2-thing", base: "main", defaultBranch: "main",
  draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN", updatedAt: "2026-11-30T00:00:00Z", author: "me",
  reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"],
};
const FEATURE: FeatureGraph = {
  name: "Push",
  tickets: [ticket("ABC-1", { status: "Done", statusCategory: "done" }), ticket("ABC-2"), ticket("ABC-3"), ticket("ABC-4"), ticket("OUT-1", { outside: true })],
  links: [{ blocker: "ABC-1", blocked: "ABC-2" }, { blocker: "ABC-2", blocked: "ABC-3" }, { blocker: "OUT-1", blocked: "ABC-4" }],
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
/** Sends the dashboard the state again, as a refresh would. */
let push: () => void;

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

/** Serves the dashboard with these features and opens it, ready once the header has rendered. */
async function open(features: FeatureGraph[]) {
  const { items, needs, myPrs } = buildSnapshot({
    worktrees: [], myPrs: [PR], reviewRequests: [], tickets: [], sessions: [], keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  const snapshot: Snapshot = {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date(NOW).toISOString(), items, reviewRequests: [], needs, myPrs, sessions: [], errors: [],
    features: buildFeatures(features, items, needs),
  };
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: [],
    go: async () => ({ ok: true, dryRun: false, itemKey: "x", need: { kind: "ci", detail: "", priority: 1 }, action: "open-url" }),
    sessions: { adapter, ctx: { now: NOW, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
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
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await page.locator("#prs .tile").first().waitFor();
}

const tab = () => page.locator("#tools .tool-tab.feature");
const card = (key: string): Locator => page.locator(`.fcard[data-key="${key}"]`);
const classes = async (key: string) => (await card(key).getAttribute("class"))?.split(/\s+/) ?? [];
async function openFeature() {
  await tab().click();
  await card("ABC-1").waitFor();
}

describe("the feature tab", () => {
  describe("with no features configured", () => {
    beforeEach(() => open([]));

    test("shows no feature tab", async () => {
      expect(await tab().count()).toBe(0);
    });
  });

  describe("with a feature configured", () => {
    beforeEach(() => open([FEATURE]));

    test("is named after the feature", async () => {
      expect(await tab().textContent()).toBe("Push");
    });

    test("leaves the dashboard showing until tapped", async () => {
      expect(await page.locator("#feature-view").isHidden()).toBe(true);
    });
  });
});

describe("a feature's board", () => {
  beforeEach(async () => {
    await open([FEATURE]);
    await openFeature();
  });

  test("hides the dashboard", async () => {
    expect(await page.locator("main").isHidden()).toBe(true);
  });

  test("has a column per wave", async () => {
    expect(await page.locator(".wave h3").allTextContents()).toEqual(["Wave 11/2", "Wave 20/1", "Wave 30/1"]);
  });

  test("says how many tickets are done", async () => {
    expect(await page.locator(".feature-done").textContent()).toBe("1 of 4 done");
  });

  test("shows each card's state", async () => {
    expect(await card("ABC-2").locator(".fstate").textContent()).toBe("In review");
  });

  test("links a card's key to its ticket", async () => {
    expect(await card("ABC-3").locator(".fkey").getAttribute("href")).toBe("https://tracker/browse/ABC-3");
  });

  test("links a card's PR", async () => {
    expect(await card("ABC-2").locator(".row-chip.pr").getAttribute("href")).toBe(PR.url);
  });

  test("says what a card waits on", async () => {
    expect(await card("ABC-4").locator(".fwait").textContent()).toBe("waits on OUT-1");
  });

  test("lists the warnings", async () => {
    expect(await page.locator(".feature-warn li").allTextContents()).toEqual(["OUT-1, outside the feature, isn't done and holds up ABC-4"]);
  });

  test("outlines the critical path", async () => {
    expect(await page.locator(".fcard.critical").evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.key))).toEqual(["ABC-2", "ABC-3"]);
  });

  describe("after tapping the home button", () => {
    beforeEach(() => page.locator("#home").click());

    test("shows the dashboard again", async () => {
      expect(await page.locator("main").isVisible()).toBe(true);
    });
  });
});

describe("tapping a card", () => {
  beforeEach(async () => {
    await open([FEATURE]);
    await openFeature();
    await card("ABC-2").click();
  });

  test("selects it", async () => {
    expect(await classes("ABC-2")).toContain("selected");
  });

  test("lights up what it waits on", async () => {
    expect(await classes("ABC-1")).toContain("upstream");
  });

  test("lights up what waits on it", async () => {
    expect(await classes("ABC-3")).toContain("downstream");
  });

  test("dims the unrelated cards", async () => {
    expect(await classes("ABC-4")).toContain("dim");
  });

  describe("and tapping it again", () => {
    beforeEach(() => card("ABC-2").click());

    test("clears the selection", async () => {
      expect(await page.locator(".fcard.dim").count()).toBe(0);
    });
  });
});

describe("a live update while the board is scrolled", () => {
  beforeEach(async () => {
    await open([FEATURE]);
    await page.setViewportSize({ width: 320, height: 600 });
    await openFeature();
    await page.locator(".waves").evaluate((el) => { el.scrollLeft = 150; });
    const before = await page.locator(".waves").elementHandle();
    push();
    await page.waitForFunction((old) => !old?.isConnected, before);
  });

  test("keeps the board where it was scrolled to", async () => {
    expect(await page.locator(".waves").evaluate((el) => el.scrollLeft)).toBe(150);
  });
});

describe("a feature whose tickets share one group", () => {
  beforeEach(async () => {
    await open([{ ...FEATURE, tickets: FEATURE.tickets.map((t) => ({ ...t, group: "Webhooks" })) }]);
    await openFeature();
  });

  test("names the group in a legend", async () => {
    expect(await page.locator(".feature-legend .legend").allTextContents()).toEqual(["Webhooks"]);
  });
});

describe("opening another feature after scrolling one", () => {
  beforeEach(async () => {
    await open([FEATURE, { ...FEATURE, name: "Pull" }]);
    await page.setViewportSize({ width: 320, height: 600 });
    await tab().first().click();
    await card("ABC-1").waitFor();
    await page.locator(".waves").evaluate((el) => { el.scrollLeft = 150; });
    await tab().nth(1).click();
    await page.locator(".feature-head", { hasText: "Pull" }).waitFor();
  });

  test("starts the other board at its first wave", async () => {
    expect(await page.locator(".waves").evaluate((el) => el.scrollLeft)).toBe(0);
  });
});
