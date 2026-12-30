// Factory mode in a real browser: the dashboard page served by the real routes, fed a snapshot the real engine built
// from stub factories and PRs. Run with `bun run test:ui` (needs `bunx playwright install chromium` once).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { buildFeature } from "../../src/features";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import { type FeatureGraph, type FeatureTicket, type FeatureView, type PullRequest, SCHEMA_VERSION, type Session, type Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const CHECKOUT = "Checkout v2";
const CHECKOUT_HASH = "#factory=Checkout%20v2";
/** How the server words a factory whose source failed. */
const READ_FAILED = "Couldn't read it (stub)";
const TRACKER_DOWN = `${READ_FAILED}: the tracker said 503`;
/** Narrow enough for the wave board: a wider window gets the god's-eye view, which gods-eye.ui.ts covers. */
const PHONE = { width: 390, height: 844 };

const ticket = (key: string, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://tracker.test/browse/${key}`, ...over,
});
/** One of my PRs, green and waiting on its reviewer unless told otherwise. */
const pr = (number: number, branch: string, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/app", number, title: `PR ${number}`, url: `https://code.test/acme/app/pull/${number}`, branch, base: "main", defaultBranch: "main",
  draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN", updatedAt: "2026-11-30T00:00:00Z", author: "me",
  reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"], ...over,
});

/** In review on CHK-2, failing on CHK-5 (so it needs me), and failing on a ticket no factory has. */
const PRS = [pr(12, "CHK-2-payment-form"), pr(15, "CHK-5-receipt-email", { ci: "FAILURE" }), pr(20, "OPS-9-log-rotation", { ci: "FAILURE" })];
/** Three waves: CHK-1 is done, CHK-2 then CHK-3 are the critical path, and CHK-4 is held by a ticket outside. */
const GRAPH: FeatureGraph = {
  name: CHECKOUT,
  tickets: [ticket("CHK-1", { status: "Done", statusCategory: "done" }), ticket("CHK-2"), ticket("CHK-3"), ticket("CHK-4"), ticket("CHK-5"), ticket("PAY-1", { outside: true })],
  links: [{ blocker: "CHK-1", blocked: "CHK-2" }, { blocker: "CHK-2", blocked: "CHK-3" }, { blocker: "PAY-1", blocked: "CHK-4" }],
};
/** A factory the server lists but hasn't read. */
const UNREAD: FeatureGraph = { name: "Search revamp", tickets: [], links: [] };

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
/** The factories the page asked the server to read, in order. */
let refreshed: (string | undefined)[];
/** What the server is serving: a test changes it, then `push()`es. */
let snapshot: Snapshot;
/** Why the server's next read of a factory fails; undefined when it succeeds. */
let readError: string | undefined;
/** The agent sessions the page asked to bring forward. */
let focused: string[];
/** Lets a held read finish. */
let finishRead: () => void;
/** Sends the dashboard the state again, as a read that changed something would. */
let push: () => void;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  finishRead?.(); // a read still held would keep its request, and so the server, open
  await page?.close();
  server?.stop(true);
  server = undefined;
});

interface Opening {
  factories?: FeatureGraph[];
  /** The address's fragment, for a page already paired; without one the page opens from its pairing link. */
  hash?: string;
  /** The whole fragment, pairing token included. */
  pairingHash?: string;
  /** Makes reading a factory fail with this error. */
  readFails?: string;
  /** Keeps a factory's read going until `finishRead()`. */
  holdRead?: boolean;
  /** An agent on CHK-2: at work, or as these fields say. */
  agent?: boolean | Partial<Session>;
  /** Configures a tool shown as a tab, named Review. */
  tool?: boolean;
  viewport?: { width: number; height: number };
}

/** Serves the dashboard with these factories and opens it, ready once it has rendered. */
async function open({ factories = [GRAPH, UNREAD], hash, pairingHash, readFails, holdRead, agent, tool, viewport }: Opening = {}) {
  const sessions: Session[] = agent ? [{ workspaceRef: "WS-1", title: "Payment form", cwd: "/w/CHK-2-payment-form", waiting: false, source: "stub", itemKey: "CHK-2", ...(agent !== true && agent) }] : [];
  const { items, needs, myPrs } = buildSnapshot({
    worktrees: [], myPrs: PRS, reviewRequests: [], tickets: [], sessions, keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  const features: FeatureView[] = factories.map((g) => {
    const view = buildFeature(g, items, needs);
    return g.tickets.length ? view : { ...view, warnings: ["Not read yet"] };
  });
  snapshot = { schemaVersion: SCHEMA_VERSION, generatedAt: new Date(NOW).toISOString(), items, reviewRequests: [], needs, myPrs, sessions, features, errors: [] };
  refreshed = [];
  focused = [];
  readError = readFails;
  const held = new Promise<void>((done) => (finishRead = done));
  const toolConfig = { review: { name: "Review", url: "", show: "tab" as const } };
  const adapter: SessionSource = { collect: async () => [], focus: async (ref) => void focused.push(ref) };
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
    ...(tool && {
      tools: {
        config: toolConfig,
        list: () => [{ id: "review", name: "Review", show: "tab" as const, remote: false, ownOpen: false, up: true, links: { agent: false, worktree: false, ticket: false, session: false } }],
      },
    }),
    refreshNow: async (feature) => {
      refreshed.push(feature);
      if (holdRead) await held;
      // As the real server does: a failed read is the factory's first warning, and a read that works takes it away.
      const view = snapshot.features.find((f) => f.name === feature);
      const failed = readError;
      if (view) view.warnings = [...(failed ? [failed] : []), ...view.warnings.filter((w) => !w.startsWith(READ_FAILED))];
      push();
      if (failed) throw new Error(failed);
      return snapshot.generatedAt;
    },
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
  toolConfig.review.url = `http://127.0.0.1:${server.port}`; // the tool's tab loads this server, not somewhere outside the test
  page = await browser.newPage(viewport ? { viewport } : {});
  if (hash !== undefined) await page.addInitScript((t) => localStorage.setItem("work-token", t), TOKEN);
  await page.goto(`http://127.0.0.1:${server.port}/${pairingHash ?? hash ?? `#token=${TOKEN}`}`);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
}

const address = () => page.evaluate(() => location.hash);
const visible = (selector: string) => page.locator(selector).isVisible();
/** Opens a tool from the header's Tools button, as a tap on it, then on the tool, does. */
async function pickTool(name: string) {
  await page.locator("#tools-open").click();
  await page.locator("#jump .jump-opt", { hasText: name }).click();
}
const toggle = () => page.locator("#mode");
const row = (name: string): Locator => page.locator(`.frow[data-factory="${name}"]`);
const card = (key: string): Locator => page.locator(`#factory-view [data-key="${key}"]`);
const classes = async (l: Locator) => (await l.getAttribute("class"))?.split(/\s+/) ?? [];
const need = (key: string): Locator => page.locator(`#needs .tile:has(.key:text-is("${key}"))`);
/** Everything on the factory's page that says its read failed: a banner, or a warning. */
const readFailure = () => page.locator("#factory-view .ferror, #factory-view .fwarn li").filter({ hasText: "Couldn't re" });
/** The crumb's last part: the factory the page is showing. */
const shownFactory = () => page.locator(".fcrumb b").textContent();
/** How far the page's content runs past the window's right edge. */
const overflow = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);

/** Where a thing's left and right edges are, across the window. */
async function edges(l: Locator) {
  const box = (await l.boundingBox())!;
  return { left: box.x, right: box.x + box.width };
}
/** Goes back to the overview by the arrow, then into the factory again. */
async function reopenFactory() {
  await page.locator(".fback").click();
  await row(CHECKOUT).locator(".frow-open").click();
  await card("CHK-1").waitFor();
}

async function openOverview() {
  await page.locator("#mode-factory").click();
  await row(CHECKOUT).waitFor();
}
async function openFactory() {
  await openOverview();
  await row(CHECKOUT).locator(".frow-open").click();
  await card("CHK-1").waitFor();
}
/** Taps a card away from its key and gives the address the tap would open, without opening it. */
async function addressOpenedBy(key: string) {
  await page.evaluate(() => {
    document.addEventListener("click", (e) => {
      e.preventDefault();
      (window as unknown as { opened?: string }).opened = (e.target as Element).closest("a")?.href;
    }, { capture: true });
  });
  await card(key).click({ position: { x: 100, y: 40 } });
  return page.evaluate(() => (window as unknown as { opened?: string }).opened);
}

describe("the Your moves | Factory toggle", () => {
  describe("with no factory configured", () => {
    beforeEach(() => open({ factories: [] }));

    test("is hidden", async () => {
      expect(await toggle().isVisible()).toBe(false);
    });
  });

  describe("with no factory configured and a factory address", () => {
    beforeEach(() => open({ factories: [], hash: "#factory" }));

    test("still shows Your moves", async () => {
      expect(await visible("main")).toBe(true);
    });
  });

  describe("with factories configured", () => {
    beforeEach(() => open());

    test("is shown", async () => {
      expect(await toggle().isVisible()).toBe(true);
    });

    test("counts the factories", async () => {
      expect(await page.locator("#mode-factory").textContent()).toBe("Factory 2");
    });

    test("starts on Your moves", async () => {
      expect(await visible("main")).toBe(true);
    });

    test("keeps the overview out of sight until asked", async () => {
      expect(await visible("#factory-view")).toBe(false);
    });

    describe("once Factory is tapped", () => {
      beforeEach(openOverview);

      test("hides Your moves", async () => {
        expect(await visible("main")).toBe(false);
      });

      test("puts the overview in the address", async () => {
        expect(await address()).toBe("#factory");
      });

      test("marks Factory as the mode on show", async () => {
        expect(await classes(page.locator("#mode-factory"))).toContain("on");
      });

      describe("and a header counter is tapped", () => {
        beforeEach(() => page.locator("#counters .counter", { hasText: "CI red" }).click());

        test("shows Your moves again", async () => {
          expect(await visible("main")).toBe(true);
        });
      });

      describe("and the home button is tapped", () => {
        beforeEach(() => page.locator("#home").click());

        test("shows Your moves again", async () => {
          expect(await visible("main")).toBe(true);
        });
      });

      describe("and Your moves is tapped", () => {
        beforeEach(() => page.locator("#mode-moves").click());

        test("shows Your moves again", async () => {
          expect(await visible("main")).toBe(true);
        });

        test("clears the address", async () => {
          expect(await address()).toBe("");
        });
      });
    });
  });
});

describe("the factory overview", () => {
  beforeEach(async () => {
    await open();
    await openOverview();
  });

  test("has a row per factory, in the config's order", async () => {
    expect(await page.locator(".frow .frow-open").allTextContents()).toEqual([CHECKOUT, "Search revamp"]);
  });

  describe("a factory that has been read", () => {
    test("stacks a bar segment per state it has tickets in", async () => {
      expect(await row(CHECKOUT).locator(".fbar i").evaluateAll((segs) => segs.map((s) => s.className))).toEqual(["s-done", "s-needs-you", "s-in-review", "s-held", "s-blocked"]);
    });

    test("sizes a bar segment by its share of the tickets", async () => {
      expect(await row(CHECKOUT).locator(".fbar i.s-done").evaluate((s) => (s as HTMLElement).style.flexGrow)).toBe("1");
    });

    test("counts the tickets in each state", async () => {
      expect(await row(CHECKOUT).locator(".fcount").allTextContents()).toEqual(["1Done", "1Needs you", "1In review", "1Held", "1Blocked"]);
    });

    test("says how many are done of how many", async () => {
      expect(await row(CHECKOUT).locator(".fact-done b").textContent()).toBe("1/5");
    });

    test("says how many waves it has", async () => {
      expect(await row(CHECKOUT).locator(".fact-waves b").textContent()).toBe("3");
    });

    test("says how long its critical path is", async () => {
      expect(await row(CHECKOUT).locator(".fact-critical b").textContent()).toBe("2");
    });

    test("counts its warnings", async () => {
      expect(await row(CHECKOUT).locator(".fact.warn b").textContent()).toBe("⚠ 1");
    });

    test("keeps its warnings folded away", async () => {
      expect(await row(CHECKOUT).locator(".fwarn").count()).toBe(0);
    });

    describe("once its warning count is tapped", () => {
      beforeEach(() => row(CHECKOUT).locator(".fact.warn").click());

      test("spells the warnings out", async () => {
        expect(await row(CHECKOUT).locator(".fwarn li").allTextContents()).toEqual(["PAY-1, outside the feature, isn't done and holds up CHK-4"]);
      });

      test("stays on the overview", async () => {
        expect(await address()).toBe("#factory");
      });

      describe("and tapped again", () => {
        beforeEach(() => row(CHECKOUT).locator(".fact.warn").click());

        test("folds the warnings away", async () => {
          expect(await row(CHECKOUT).locator(".fwarn").count()).toBe(0);
        });
      });
    });

    describe("once tapped", () => {
      beforeEach(() => row(CHECKOUT).click({ position: { x: 30, y: 20 } }));

      test("opens the factory, its name encoded in the address", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });
    });
  });

  describe("a factory that hasn't been read", () => {
    test("says so in its row", async () => {
      expect(await row("Search revamp").locator(".frow-note").textContent()).toBe("Not read yet");
    });

    test("has no bar", async () => {
      expect(await row("Search revamp").locator(".fbar").count()).toBe(0);
    });

    test("still links to its own page", async () => {
      expect(await row("Search revamp").locator(".frow-open").getAttribute("href")).toBe("#factory=Search%20revamp");
    });
  });
});

describe("opening a factory", () => {
  describe("from the overview", () => {
    beforeEach(async () => {
      await open();
      await openFactory();
    });

    test("asks the server to read that factory now", () => {
      expect(refreshed).toEqual([CHECKOUT]);
    });

    test("names the factory", async () => {
      expect(await shownFactory()).toBe(CHECKOUT);
    });
  });

  describe("while the read is running", () => {
    beforeEach(async () => {
      await open({ holdRead: true });
      await openFactory();
    });

    test("says it's reading", async () => {
      expect(await page.locator(".freading").textContent()).toBe("reading…");
    });

    test("shows the board it already had", async () => {
      expect(await card("CHK-2").isVisible()).toBe(true);
    });

    describe("and once it finishes", () => {
      beforeEach(async () => {
        finishRead();
        await page.locator(".freading").waitFor({ state: "detached" });
      });

      test("shows no error", async () => {
        expect(await page.locator(".ferror").count()).toBe(0);
      });
    });
  });

  describe("when the read fails", () => {
    beforeEach(async () => {
      await open({ readFails: TRACKER_DOWN });
      await openFactory();
      await readFailure().first().waitFor();
    });

    test("shows its error once, from the factory's warnings", async () => {
      expect(await readFailure().allTextContents()).toEqual([TRACKER_DOWN]);
    });

    test("stops saying it's reading", async () => {
      expect(await page.locator(".freading").count()).toBe(0);
    });

    describe("and a later update comes without the warning", () => {
      beforeEach(async () => {
        const view = snapshot.features.find((f) => f.name === CHECKOUT)!;
        view.warnings = view.warnings.filter((w) => w !== TRACKER_DOWN);
        push();
        await page.locator(".fwarn li", { hasText: "503" }).waitFor({ state: "detached" });
      });

      test("shows no read error", async () => {
        expect(await readFailure().count()).toBe(0);
      });
    });
  });

  describe("when the server can't be reached", () => {
    beforeEach(async () => {
      await open();
      await openOverview();
      server?.stop(true);
      await row(CHECKOUT).locator(".frow-open").click();
      await page.locator(".ferror").waitFor();
    });

    test("says it couldn't reach the server", async () => {
      expect(await page.locator(".ferror").textContent()).toBe("Couldn't reach the server");
    });
  });

  describe("again while its read is still running", () => {
    beforeEach(async () => {
      await open({ holdRead: true });
      await openFactory();
      await reopenFactory();
    });

    test("starts no second read", () => {
      expect(refreshed).toEqual([CHECKOUT]);
    });

    test("still says it's reading", async () => {
      expect(await page.locator(".freading").count()).toBe(1);
    });
  });

  describe("again, with a read that works after one that failed", () => {
    beforeEach(async () => {
      await open({ readFails: TRACKER_DOWN });
      await openFactory();
      await readFailure().first().waitFor();
      readError = undefined;
      await reopenFactory();
      await readFailure().first().waitFor({ state: "detached" });
    });

    test("reads it again", () => {
      expect(refreshed).toEqual([CHECKOUT, CHECKOUT]);
    });

    test("clears the older error", async () => {
      expect(await readFailure().count()).toBe(0);
    });
  });

  describe("by its row's link", () => {
    beforeEach(async () => {
      await open({ holdRead: true }); // a read that finished would draw the page again
      await openOverview();
      await page.evaluate(() => {
        const w = window as unknown as { draws: number };
        w.draws = 0;
        new MutationObserver((ms) => {
          for (const m of ms) for (const n of m.addedNodes) if ((n as Element).classList?.contains("fhead")) w.draws++;
        }).observe(document.getElementById("factory-view")!, { childList: true });
      });
      await row(CHECKOUT).locator(".frow-open").click();
      await card("CHK-1").waitFor();
      await page.waitForTimeout(100); // long enough for a second event about the same navigation
    });

    test("draws the factory once", async () => {
      expect(await page.evaluate(() => (window as unknown as { draws: number }).draws)).toBe(1);
    });
  });

  describe("that hasn't been read", () => {
    beforeEach(async () => {
      await open({ hash: "#factory=Search%20revamp" });
      await page.locator(".fwarn").waitFor();
    });

    test("shows why it has nothing", async () => {
      expect(await page.locator(".fwarn li").allTextContents()).toEqual(["Not read yet"]);
    });

    test("has no board", async () => {
      expect(await page.locator(".waves").count()).toBe(0);
    });
  });
});

describe("a factory's wave board", () => {
  beforeEach(async () => {
    await open({ viewport: PHONE });
    await openFactory();
  });

  test("has a column per wave", async () => {
    expect(await page.locator(".wave h3").evaluateAll((hs) => hs.map((h) => h.firstChild?.textContent))).toEqual(["Wave 1", "Wave 2", "Wave 3"]);
  });

  test("counts the done cards in each wave", async () => {
    expect(await page.locator(".wave h3 span").allTextContents()).toEqual(["1/3", "0/1", "0/1"]);
  });

  test("puts each card in its wave's column", async () => {
    expect(await page.locator(".wave").nth(1).locator(".fcard").evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.key))).toEqual(["CHK-2"]);
  });

  test("names a card's state", async () => {
    expect(await card("CHK-2").locator(".fstate").textContent()).toBe("In review");
  });

  test("colours a card by its state", async () => {
    expect(await classes(card("CHK-5"))).toContain("s-needs-you");
  });

  test("shows a ticket waiting on something outside as held", async () => {
    expect(await card("CHK-4").locator(".fstate").textContent()).toBe("Held");
  });

  test("marks the cards on the critical path", async () => {
    expect(await page.locator(".fcard.critical").evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.key))).toEqual(["CHK-2", "CHK-3"]);
  });

  test("says whose move a card is", async () => {
    expect(await card("CHK-3").locator(".fmove b").textContent()).toBe("Upstream");
  });

  test("says why it's their move", async () => {
    expect(await card("CHK-3").locator(".fmove span").textContent()).toBe("waits on 1 ticket");
  });

  test("gives a finished card no move", async () => {
    expect(await card("CHK-1").locator(".fmove").count()).toBe(0);
  });

  test("says which station a card is at", async () => {
    expect(await card("CHK-2").locator(".fstation").textContent()).toBe("at Review");
  });

  test("says how many tickets a card frees", async () => {
    expect(await card("CHK-2").locator(".ffrees").textContent()).toBe("frees 1");
  });

  test("links a card's key to its ticket", async () => {
    expect(await card("CHK-2").locator(".fkey").getAttribute("href")).toBe("https://tracker.test/browse/CHK-2");
  });

  describe("a card with a PR, once tapped", () => {
    test("opens the PR", async () => {
      expect(await addressOpenedBy("CHK-2")).toBe("https://code.test/acme/app/pull/12");
    });
  });

  describe("a card with no PR, once tapped", () => {
    test("opens its ticket", async () => {
      expect(await addressOpenedBy("CHK-3")).toBe("https://tracker.test/browse/CHK-3");
    });
  });

  describe("after the back arrow", () => {
    beforeEach(async () => {
      await page.locator(".fback").click();
      await row(CHECKOUT).waitFor();
    });

    test("shows the overview again", async () => {
      expect(await row(CHECKOUT).isVisible()).toBe(true);
    });
  });
});

describe("a card whose ticket's agent is paused on a usage limit", () => {
  beforeEach(async () => {
    await open({ agent: { state: "paused", resetsAt: new Date(Date.now() + 3_600_000).toISOString() }, viewport: PHONE });
    await openFactory();
  });

  test("carries an Agent paused chip", async () => {
    expect(await card("CHK-2").locator(".fchips .row-chip").allTextContents()).toEqual(["Agent paused"]);
  });

  test("colours the chip paused", async () => {
    expect(await card("CHK-2").locator(".fchips .row-chip").getAttribute("class")).toBe("row-chip paused");
  });
});

describe("a card whose ticket has an agent on it", () => {
  beforeEach(async () => {
    await open({ agent: true, viewport: PHONE });
    await openFactory();
  });

  test("carries an Agent chip", async () => {
    expect(await card("CHK-2").locator(".fchips .row-chip").allTextContents()).toEqual(["Agent"]);
  });

  describe("once the chip is tapped", () => {
    beforeEach(async () => {
      await card("CHK-2").locator(".fchips .row-chip").click();
      await page.locator("#toast:not([hidden])").waitFor();
    });

    test("brings that agent forward", () => {
      expect(focused).toEqual(["WS-1"]);
    });
  });
});

describe("a tool opened from Factory mode", () => {
  beforeEach(async () => {
    await open({ tool: true });
    await openOverview();
    await pickTool("Review");
    await page.locator("#tool-view").waitFor();
  });

  test("shows the tool", async () => {
    expect(await visible("#tool-view")).toBe(true);
  });

  test("hides the factory view", async () => {
    expect(await visible("#factory-view")).toBe(false);
  });

  test("keeps Your moves hidden", async () => {
    expect(await visible("main")).toBe(false);
  });

  describe("then its tab tapped again", () => {
    beforeEach(() => pickTool("Review"));

    test("shows the factory view again", async () => {
      expect(await visible("#factory-view")).toBe(true);
    });
  });

  describe("then Back", () => {
    beforeEach(async () => {
      await page.goBack();
      await page.locator("main").waitFor();
    });

    test("closes the tool", async () => {
      expect(await visible("#tool-view")).toBe(false);
    });
  });
});

describe("a live update while the board is scrolled sideways", () => {
  beforeEach(async () => {
    await open({ hash: CHECKOUT_HASH, viewport: PHONE });
    await card("CHK-1").waitFor();
    await page.locator(".waves").evaluate((el) => { el.scrollLeft = 150; });
    const before = await page.locator(".waves").elementHandle();
    push();
    await page.waitForFunction((old) => !old?.isConnected, before);
  });

  test("keeps the board where it was scrolled to", async () => {
    expect(await page.locator(".waves").evaluate((el) => el.scrollLeft)).toBe(150);
  });

  test("reads the factory no more than the once it was opened", () => {
    expect(refreshed).toEqual([CHECKOUT]);
  });
});

describe("factory addresses", () => {
  describe("#factory", () => {
    beforeEach(() => open({ hash: "#factory" }));

    test("opens the overview", async () => {
      expect(await row(CHECKOUT).isVisible()).toBe(true);
    });

    test("reads no factory", () => {
      expect(refreshed).toEqual([]);
    });
  });

  describe("#factory=<name>", () => {
    beforeEach(async () => {
      await open({ hash: CHECKOUT_HASH });
      await card("CHK-1").waitFor();
    });

    test("opens that factory", async () => {
      expect(await shownFactory()).toBe(CHECKOUT);
    });

    test("reads that factory", () => {
      expect(refreshed).toEqual([CHECKOUT]);
    });

    test("highlights no card", async () => {
      expect(await page.locator(".fcard.target").count()).toBe(0);
    });

    describe("after a reload", () => {
      beforeEach(async () => {
        await page.reload();
        await card("CHK-1").waitFor();
      });

      test("is still on that factory", async () => {
        expect(await shownFactory()).toBe(CHECKOUT);
      });
    });
  });

  describe("#factory=<name>&ticket=<KEY>", () => {
    beforeEach(async () => {
      await open({ hash: `${CHECKOUT_HASH}&ticket=CHK-3`, viewport: PHONE });
      await card("CHK-3").waitFor();
    });

    test("highlights that card", async () => {
      expect(await page.locator(".fcard.target").evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.key))).toEqual(["CHK-3"]);
    });

    test("scrolls that card's left edge into view", async () => {
      expect((await edges(card("CHK-3"))).left).toBeGreaterThanOrEqual(0);
    });

    test("scrolls that card's right edge into view", async () => {
      expect((await edges(card("CHK-3"))).right).toBeLessThanOrEqual(390);
    });
  });

  describe("#factory=<name>&ticket=<KEY> on a phone too short to show the board", () => {
    beforeEach(async () => {
      await open({ hash: `${CHECKOUT_HASH}&ticket=CHK-5`, viewport: { width: 390, height: 600 } });
      await card("CHK-5").waitFor();
    });

    test("scrolls the board toward putting that card in its middle, as far as the board goes", async () => {
      const off = await card("CHK-5").evaluate((el) => {
        const view = el.closest(".factory-view")!, v = view.getBoundingClientRect(), c = el.getBoundingClientRect();
        const centred = view.scrollTop + c.top + c.height / 2 - (v.top + v.height / 2);
        return view.scrollTop - Math.min(view.scrollHeight - view.clientHeight, centred);
      });
      expect(Math.abs(off)).toBeLessThanOrEqual(1);
    });
  });

  describe("a name no factory has", () => {
    beforeEach(() => open({ hash: "#factory=Nowhere" }));

    test("says there's no such factory", async () => {
      expect(await page.locator("#factory-view .empty").textContent()).toBe("No factory called “Nowhere” is configured.");
    });
  });

  describe("Back", () => {
    beforeEach(async () => {
      await open();
      await openFactory();
    });

    describe("from a factory", () => {
      beforeEach(async () => {
        await page.goBack();
        await row(CHECKOUT).waitFor();
      });

      test("returns to the overview", async () => {
        expect(await address()).toBe("#factory");
      });

      describe("and Back again", () => {
        beforeEach(async () => {
          await page.goBack();
          await page.locator("main").waitFor();
        });

        test("returns to Your moves", async () => {
          expect(await visible("#factory-view")).toBe(false);
        });

        describe("then Forward", () => {
          beforeEach(async () => {
            await page.goForward();
            await row(CHECKOUT).waitFor();
          });

          test("returns to the overview", async () => {
            expect(await address()).toBe("#factory");
          });
        });
      });
    });
  });

  describe("on a pairing link that also names a factory", () => {
    beforeEach(async () => {
      await open({ pairingHash: `#token=${TOKEN}&factory=Checkout%20v2` });
      await card("CHK-1").waitFor();
    });

    test("pairs the page", async () => {
      expect(await page.evaluate(() => localStorage.getItem("work-token"))).toBe(TOKEN);
    });

    test("takes the token out of the address and keeps the factory", async () => {
      expect(await address()).toBe(CHECKOUT_HASH);
    });

    test("opens that factory", async () => {
      expect(await shownFactory()).toBe(CHECKOUT);
    });
  });

  describe("on a pairing link alone", () => {
    beforeEach(() => open());

    test("leaves the address empty", async () => {
      expect(await address()).toBe("");
    });
  });
});

describe("a need on Your moves", () => {
  beforeEach(() => open({ viewport: PHONE }));

  describe("whose ticket is in a factory", () => {
    test("carries a chip named after the factory", async () => {
      expect(await need("CHK-5").locator(".chip.factory").textContent()).toBe("Checkout v2 ›");
    });

    describe("once its chip is tapped", () => {
      beforeEach(async () => {
        await need("CHK-5").locator(".chip.factory").click();
        await card("CHK-5").waitFor();
      });

      test("opens the factory at that ticket", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-5`);
      });

      test("highlights that ticket's card", async () => {
        expect(await classes(card("CHK-5"))).toContain("target");
      });
    });
  });

  describe("whose ticket is in no factory", () => {
    test("carries no factory chip", async () => {
      expect(await need("OPS-9").locator(".chip.factory").count()).toBe(0);
    });
  });
});

describe("Factory mode's width", () => {
  const SIZES = [
    { name: "a phone", viewport: PHONE },
    { name: "an iPad upright", viewport: { width: 820, height: 1180 } },
    { name: "an iPad on its side", viewport: { width: 1180, height: 820 } },
  ];

  for (const { name, viewport } of SIZES) {
    describe(`on ${name}`, () => {
      describe("the overview", () => {
        beforeEach(async () => {
          await open({ hash: "#factory", viewport });
          await row(CHECKOUT).locator(".fact.warn").click();
        });

        test("fits the page across", async () => {
          expect(await overflow()).toBeLessThanOrEqual(0);
        });

        test("keeps a row's left edge inside the page", async () => {
          expect((await edges(row(CHECKOUT))).left).toBeGreaterThanOrEqual(0);
        });

        test("keeps a row's right edge inside the page", async () => {
          expect((await edges(row(CHECKOUT))).right).toBeLessThanOrEqual(viewport.width);
        });
      });

      describe("a factory", () => {
        beforeEach(async () => {
          await open({ hash: CHECKOUT_HASH, viewport });
          await card("CHK-1").waitFor();
        });

        test("fits the page across", async () => {
          expect(await overflow()).toBeLessThanOrEqual(0);
        });

        test("keeps the board's left edge inside the page", async () => {
          expect((await edges(page.locator(".waves, .ge-plate"))).left).toBeGreaterThanOrEqual(0);
        });

        test("keeps the board's right edge inside the page", async () => {
          expect((await edges(page.locator(".waves, .ge-plate"))).right).toBeLessThanOrEqual(viewport.width);
        });
      });
    });
  }
});
