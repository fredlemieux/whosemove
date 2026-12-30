// The header's layout at every window width, in a real browser against the real routes: where the navigation, the
// counters and the connection controls sit, and what the counters give up as the window narrows. Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { buildFeature } from "../../src/features";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import { type FeatureGraph, type PullRequest, SCHEMA_VERSION, type Session, type Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const HEIGHT = 900;
/** A big monitor, a laptop, a small laptop, an iPad on its side and upright, and a phone. */
const WIDTHS = [1920, 1512, 1280, 1024, 768, 390];
const PHONE = 390;
/** Wide enough for the whole bar with nothing shortened, whatever the font. */
const ROOMY = 2400;
/** Two things are on one line when their middles are this close, in px. */
const SAME_LINE = 6;
/** Two things are next to each other when the gap between them is under this, in px: the header's widest gap is 14. */
const NEXT_TO = 25;
/** The header's padding, less what the theme button's hit area reaches into it, is under this, in px. */
const EDGE = 21;

const pr = (number: number, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/app", number, title: `PR ${number}`, url: `https://code.test/acme/app/pull/${number}`, branch: `ABC-${number}-thing`, base: "main",
  defaultBranch: "main", draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN", updatedAt: "2026-11-30T00:00:00Z",
  author: "me", reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"], ...over,
});
/** Three counters with something to count (an agent waiting, CI red, on reviewers) and three at zero. */
const PRS = [pr(1, { ci: "FAILURE" }), pr(2), pr(3)];
const SESSIONS: Session[] = [{ workspaceRef: "WS-1", surfaceId: "SF-1", title: "Payment form", cwd: "/w", waiting: true, source: "hook", state: "asking", question: "Which one?" }];
const FACTORY: FeatureGraph = {
  name: "Checkout v2",
  tickets: [{ key: "CHK-1", title: "Ticket CHK-1", status: "To Do", statusCategory: "new", url: "https://tracker.test/browse/CHK-1" }],
  links: [],
};
/** One tool shown as a tab under the header, and one that opens on its own. */
const TOOLS = [
  { id: "scott", name: "Great Scott", show: "tab" as const },
  { id: "review", name: "Review", show: "button" as const },
];

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;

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

/**
 * Serves the dashboard and opens it in a window this wide: with a factory and both tools, or `bare` of them; with
 * three counters counting something, or `quiet`, every one at zero.
 */
async function open(width: number, { bare = false, quiet = false } = {}) {
  const sessions = quiet ? [] : SESSIONS;
  const built = buildSnapshot({ worktrees: [], myPrs: quiet ? [] : PRS, reviewRequests: [], tickets: [], sessions, keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000 });
  const snapshot: Snapshot = {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date(NOW).toISOString(), ...built, reviewRequests: [], sessions,
    features: bare ? [] : [buildFeature(FACTORY, built.items, built.needs)], errors: [],
  };
  const adapter: SessionSource = { collect: async () => [] };
  const toolConfig = Object.fromEntries(TOOLS.map((t) => [t.id, { name: t.name, url: "", show: t.show }]));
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
    refreshNow: async () => snapshot.generatedAt,
    ...(!bare && {
      tools: {
        config: toolConfig,
        list: () => TOOLS.map((t) => ({ ...t, remote: false, ownOpen: false, up: true, links: { agent: false, worktree: false, ticket: false, session: false } })),
      },
    }),
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
  for (const tool of Object.values(toolConfig)) tool.url = `http://127.0.0.1:${server.port}`; // a tool's tab loads this server, not somewhere outside the test
  page = await browser.newPage({ viewport: { width, height: HEIGHT }, timezoneId: "UTC", locale: "en-GB" });
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
}

const NARROWING_STEP = 60;

/** Makes the window this wide, and waits for the header to have settled into it. */
async function resize(width: number) {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** Narrows the window a step at a time until the page says it has `reached` a layout, as dragging its edge would. */
async function narrowUntil(reached: () => boolean) {
  for (let width = ROOMY; width > PHONE; width -= NARROWING_STEP) {
    await resize(width);
    if (await page.evaluate(reached)) return;
  }
  throw new Error("the window got down to a phone's width and the header never changed");
}
/** Long enough to drag the window all the way down on a busy machine. */
const DRAG_TIMEOUT = 60_000;

const box = async (l: Locator) => (await l.boundingBox())!;
const middle = async (l: Locator) => {
  const b = await box(l);
  return b.y + b.height / 2;
};
const right = async (l: Locator) => {
  const b = await box(l);
  return b.x + b.width;
};
const left = async (l: Locator) => (await box(l)).x;
const sameLine = async (a: Locator, b: Locator) => Math.abs((await middle(a)) - (await middle(b))) <= SAME_LINE;
const name = () => page.locator("#home");
const counters = () => page.locator("#counters .counter");
const shownCounters = () => page.locator("#counters .counter:visible");
const counter = (label: string) => page.locator("#counters .counter", { hasText: label });
const toolsButton = () => page.locator("#tools-open");
/** Opens a tool from the Tools button, as a tap on it, then on the tool, does. */
async function pickTool(label: string) {
  await toolsButton().click();
  await page.locator("#jump .jump-opt", { hasText: label }).click();
}
/** What a counter says on screen, without the words it's keeping for a roomier bar. */
const said = (l: Locator) => l.evaluate((e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim());
/** How many counters each line of them holds, top line first. */
async function counterLines() {
  const tops = await shownCounters().evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  return [...new Set(tops)].map((top) => tops.filter((t) => t === top).length);
}
// What narrowUntil waits for. Each runs in the page.
const longLabelGone = () => getComputedStyle(document.querySelector("#counters .long")!).display === "none";
const zeroGone = () => !document.querySelector("#counters .zero")!.getClientRects().length;
const countersUnderName = () => document.querySelector("#counters")!.getBoundingClientRect().top >= document.querySelector("#home")!.getBoundingClientRect().bottom;
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe("the header", () => {
  for (const width of WIDTHS) {
    describe(`in a window ${width}px wide`, () => {
      beforeEach(() => open(width));

      describe("the connection controls", () => {
        test("end at the right edge", async () => {
          expect(width - (await right(page.locator("#theme")))).toBeWithin(0, EDGE);
        });

        test("keep Refresh on the name's line", async () => {
          expect(await sameLine(page.locator("#refresh"), name())).toBe(true);
        });

        test("keep the status dot on the name's line", async () => {
          expect(await sameLine(page.locator("#dot"), name())).toBe(true);
        });

        test("keep the time of the read on the name's line", async () => {
          expect(await sameLine(page.locator("#updated"), name())).toBe(true);
        });

        test("keep the theme button on the name's line", async () => {
          expect(await sameLine(page.locator("#theme"), name())).toBe(true);
        });

        test("put Refresh, then the status dot, then the time, then the theme button", async () => {
          const lefts = await Promise.all(["#refresh", "#dot", "#updated", "#theme"].map((s) => left(page.locator(s))));
          expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
        });

        test("sit right of everything else on their line", async () => {
          const others = await page.locator("#home, .nav, #counters .counter:visible").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ middle: r.top + r.height / 2, right: r.right })));
          const controls = await box(page.locator(".conn"));
          const beside = others.filter((o) => o.middle > controls.y && o.middle < controls.y + controls.height);
          expect(Math.max(await right(name()), ...beside.map((o) => o.right))).toBeLessThanOrEqual(controls.x);
        });
      });

      describe("Jump to…", () => {
        test("is on the view switch's line", async () => {
          expect(await sameLine(page.locator("#jump-open"), page.locator("#mode"))).toBe(true);
        });

        test("comes straight after the view switch", async () => {
          expect((await left(page.locator("#jump-open"))) - (await right(page.locator("#mode")))).toBeWithin(1, NEXT_TO);
        });

        test("is in a strip that stays inside the window", async () => {
          expect(await right(page.locator(".nav"))).toBeLessThanOrEqual(width);
        });
      });

      describe("the counters", () => {
        test("fill every line they take", async () => {
          const lines = await counterLines();
          expect({ lines, ragged: lines.length > 1 && lines.some((n) => n !== 3) }).toEqual({ lines, ragged: false });
        });

        test("stay inside the window", async () => {
          expect(await right(shownCounters().last())).toBeLessThanOrEqual(width);
        });
      });

      test("doesn't overflow the page sideways", async () => {
        expect(await overflow()).toBe(0);
      });
    });
  }

  describe("the navigation", () => {
    beforeEach(() => open(1512));

    test("holds Back and Forward, the view switch, Jump to… and Tools, in that order", async () => {
      expect(await page.locator(".nav").evaluate((nav) => [...nav.children].map((c) => c.id || c.className))).toEqual(["steps", "mode", "jump-open", "tools-open"]);
    });

    test("starts beside the name", async () => {
      expect((await left(page.locator(".nav"))) - (await right(name()))).toBeWithin(0, NEXT_TO);
    });

    test("is on the name's line", async () => {
      expect(await sameLine(page.locator(".nav"), name())).toBe(true);
    });

    test("ends left of the counters", async () => {
      expect(await right(page.locator(".nav"))).toBeLessThanOrEqual(await left(counters().first()));
    });

    test("calls the tools' button Tools", async () => {
      expect(await page.locator("#tools-name").textContent()).toBe("Tools");
    });

    test("doesn't list the tools in the header", async () => {
      expect(await page.locator("header").getByText("Great Scott").count()).toBe(0);
    });

    describe("with a tool's tab on show", () => {
      beforeEach(async () => {
        await pickTool("Great Scott");
        await page.locator("#tool-view").waitFor();
      });

      test("lights the Tools button", async () => {
        expect(await toolsButton().getAttribute("class")).toContain("active");
      });

      test("names the tool on show on the Tools button", async () => {
        expect(await page.locator("#tools-name").textContent()).toBe("Great Scott");
      });

      test("stops lighting Your moves", async () => {
        expect(await page.locator("#mode-moves").getAttribute("class")).not.toContain("on");
      });

      test("says Your moves isn't the view on show", async () => {
        expect(await page.locator("#mode-moves").getAttribute("aria-pressed")).toBe("false");
      });

      describe("then Your moves tapped", () => {
        beforeEach(() => page.locator("#mode-moves").click());

        test("lights Your moves again", async () => {
          expect(await page.locator("#mode-moves").getAttribute("class")).toContain("on");
        });
      });

      describe("then the tool picked again", () => {
        beforeEach(() => pickTool("Great Scott"));

        test("lights Your moves again", async () => {
          expect(await page.locator("#mode-moves").getAttribute("class")).toContain("on");
        });
      });
    });

    describe("with a tool's tab on show, opened from Factory", () => {
      beforeEach(async () => {
        await page.locator("#mode-factory").click();
        await pickTool("Great Scott");
        await page.locator("#tool-view").waitFor();
      });

      test("stops lighting Factory", async () => {
        expect(await page.locator("#mode-factory").getAttribute("class")).not.toContain("on");
      });

      test("says Factory isn't the view on show", async () => {
        expect(await page.locator("#mode-factory").getAttribute("aria-pressed")).toBe("false");
      });
    });
  });

  describe("on a phone", () => {
    beforeEach(() => open(PHONE));

    test("puts the navigation on a line of its own under the name", async () => {
      expect((await box(page.locator(".nav"))).y).toBeGreaterThanOrEqual((await box(name())).y + (await box(name())).height);
    });

    test("puts the counters under the navigation", async () => {
      expect((await box(counters().first())).y).toBeGreaterThanOrEqual((await box(page.locator(".nav"))).y + (await box(page.locator(".nav"))).height);
    });

    test("lays the counters out three to a line", async () => {
      expect(await counterLines()).toEqual([3, 3]);
    });

    test("shows the counters at zero", async () => {
      expect(await shownCounters().count()).toBe(6);
    });
  });

  // With nothing beside the name the top row has room long after the counters' own row has run out of it.
  describe("with no factory and no tools, in a window just wider than a phone", () => {
    const width = 620;
    beforeEach(() => open(width, { bare: true }));

    test("draws no Tools button", async () => {
      expect(await toolsButton().isVisible()).toBe(false);
    });

    test("still offers Jump to…", async () => {
      expect(await page.locator("#jump-open").isVisible()).toBe(true);
    });

    test("keeps the counters inside the window", async () => {
      expect(await right(shownCounters().last())).toBeLessThanOrEqual(width);
    });

    test("doesn't overflow the page sideways", async () => {
      expect(await overflow()).toBe(0);
    });
  });

  // Everything would fit on one line here with the counters at zero dropped: a phone keeps its own layout all the same.
  describe("on a phone with nothing to count, no factory and no tools", () => {
    beforeEach(() => open(PHONE, { bare: true, quiet: true }));

    test("still shows every counter", async () => {
      expect(await shownCounters().count()).toBe(6);
    });
  });

  describe("in a window with room to spare", () => {
    beforeEach(() => open(ROOMY));

    test("gives a counter its full name", async () => {
      expect(await said(counter("Agents waiting"))).toBe("1 Agents waiting");
    });

    test("spells out Refresh now", async () => {
      expect(await said(page.locator("#refresh"))).toContain("Refresh now");
    });

    test("shows the counters at zero", async () => {
      expect(await shownCounters().count()).toBe(6);
    });

    test("keeps the counters on the name's line", async () => {
      expect(await sameLine(counters().first(), name())).toBe(true);
    });
  });

  describe("as the window narrows", () => {
    beforeEach(() => open(ROOMY));

    describe("until the full labels no longer fit", () => {
      beforeEach(() => narrowUntil(longLabelGone), DRAG_TIMEOUT);

      test("still shows the counters at zero", async () => {
        expect(await shownCounters().count()).toBe(6);
      });

      test("keeps the counters on the name's line", async () => {
        expect(await sameLine(counters().first(), name())).toBe(true);
      });

      test("draws Refresh as its arrow alone", async () => {
        expect(await said(page.locator("#refresh"))).toBe("↻");
      });

      test("still calls the button Refresh now for a screen reader", async () => {
        expect(await page.locator("#refresh").getAttribute("aria-label")).toBe("Refresh now");
      });
    });

    describe("until the short labels no longer fit", () => {
      beforeEach(() => narrowUntil(zeroGone), DRAG_TIMEOUT);

      test("drops the counters at zero", async () => {
        expect(await shownCounters().evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, " ").trim()))).toEqual(["1 Waiting", "1 CI red", "2 On reviewers"]);
      });

      test("keeps the counters on the name's line", async () => {
        expect(await sameLine(counters().first(), name())).toBe(true);
      });
    });

    describe("until the counters no longer fit beside the name", () => {
      beforeEach(() => narrowUntil(countersUnderName), DRAG_TIMEOUT);

      test("shows the counters at zero again", async () => {
        expect(await shownCounters().count()).toBe(6);
      });

      test("keeps the counters on one line", async () => {
        expect(await counterLines()).toEqual([6]);
      });

      test("keeps the navigation on the name's line", async () => {
        expect(await sameLine(page.locator(".nav"), name())).toBe(true);
      });
    });

    describe("until the full labels only just fit, when another control then appears", () => {
      beforeEach(async () => {
        await narrowUntil(longLabelGone);
        await resize(page.viewportSize()!.width + NARROWING_STEP);
        await page.locator("#update").evaluate((b) => {
          b.textContent = "⬆ Restart work serve";
          (b as HTMLElement).hidden = false;
        });
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      }, DRAG_TIMEOUT);

      test("shortens the counters' labels to make room for it", async () => {
        expect(await said(counter("Agents waiting"))).toBe("1 Waiting");
      });

      test("doesn't overflow the page sideways", async () => {
        expect(await overflow()).toBe(0);
      });
    });

    describe("then widens again", () => {
      beforeEach(async () => {
        await narrowUntil(countersUnderName);
        await resize(ROOMY);
      }, DRAG_TIMEOUT);

      test("gives a counter its full name back", async () => {
        expect(await said(counter("Agents waiting"))).toBe("1 Agents waiting");
      });
    });
  });
});
