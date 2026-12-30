// The focus switcher in the header, in a real browser against the real routes and the real live connection: what it
// offers, what choosing a focus shows, and how the choice is kept in this device and in the address. Run with
// `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { focusView } from "../../src/focus";
import { handle, type ServeDeps, stateSocket, type Viewer } from "../../src/serve/app";
import { focusSnapshot, NOW, RULES } from "../fixtures/focus";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";

let browser: Browser;
let server: ReturnType<typeof Bun.serve<Viewer>> | undefined;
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

/** Serves the made-up week, with its three focuses unless `unfocused`, and `fallback` as the server's default focus. */
function serve({ unfocused = false, fallback }: { unfocused?: boolean; fallback?: string } = {}) {
  const snapshot = focusSnapshot();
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
    ...(!unfocused && { focus: { names: ["work", "side", "personal"], default: fallback, view: (s, name) => focusView(s, RULES, name) } }),
  };
  const socket = stateSocket(deps);
  server = Bun.serve<Viewer>({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => {
      const url = new URL(req.url);
      if (url.pathname !== "/ws") return handle(req, deps);
      return srv.upgrade(req, { data: socket.viewer(url) }) ? undefined : new Response("no", { status: 400 });
    },
    websocket: { open: (ws) => socket.open(ws), message: (ws, raw) => socket.message(ws, raw) },
  });
}

/** Opens the dashboard at `path` (with the token) in a window `width` wide, and waits for the first state. */
async function open(path = "/", width = 1512) {
  page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "UTC", locale: "en-GB" });
  await page.goto(`http://127.0.0.1:${server!.port}${path}#token=${TOKEN}`);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
}

const choices = () => page.locator("#focus button:not(.focus-hidden)").allTextContents();
const lit = () => page.locator("#focus button.on").textContent();
const waitingCount = () => page.locator(".counter").first().locator("b").textContent();
const focusParam = () => page.evaluate(() => new URLSearchParams(location.search).get("focus"));

/** Taps a focus, and waits for the state it shows to arrive. */
async function choose(name: string) {
  await page.locator("#focus button", { hasText: new RegExp(`^${name}$`) }).click();
  await page.locator("#focus button.on", { hasText: new RegExp(`^${name}$`) }).waitFor();
}

describe("the focus switcher", () => {
  describe("with no focus configured", () => {
    beforeEach(async () => {
      serve({ unfocused: true });
      await open();
    });

    test("isn't shown", async () => {
      expect(await page.locator("#focus").isHidden()).toBe(true);
    });
  });

  describe("with focuses configured", () => {
    beforeEach(async () => {
      serve();
      await open();
    });

    test("offers All, then each focus in config order", async () => {
      expect(await choices()).toEqual(["All", "work", "side", "personal"]);
    });

    test("starts on All", async () => {
      expect(await lit()).toBe("All");
    });

    test("says nothing is hidden on All", async () => {
      expect(await page.locator(".focus-hidden").count()).toBe(0);
    });

    test("sits on the header's top row, beside the counters", async () => {
      const [focus, counters] = await Promise.all([page.locator("#focus").boundingBox(), page.locator("#counters").boundingBox()]);
      expect(Math.abs(focus!.y + focus!.height / 2 - (counters!.y + counters!.height / 2))).toBeLessThan(6);
    });

    describe("when a focus is chosen", () => {
      beforeEach(async () => {
        await choose("side");
      });

      test("counts only that focus's waiting agents", async () => {
        expect(await waitingCount()).toBe("1");
      });

      test("lists only that focus's PRs", async () => {
        expect(await page.locator("#prs .key").allTextContents()).toEqual(["#4"]);
      });

      test("names the focus in the tab's title, with its own count", async () => {
        expect(await page.title()).toBe("(1) whosemove · side");
      });

      test("says how much other focuses hold", async () => {
        await page.setViewportSize({ width: 1800, height: 900 }); // wide enough for the full header, now it holds the jump field too
        await page.waitForFunction(() => document.querySelector("header")!.dataset.fit === "full");
        expect(await page.locator(".focus-hidden").innerText()).toBe("8 hidden in other focuses");
      });

      test("breaks that down in the hint's tooltip", async () => {
        expect(await page.locator(".focus-hidden").getAttribute("title")).toBe("3 moves, 2 agents, 1 PR, 2 factories in other focuses: tap for All");
      });

      test("puts it in the address", async () => {
        expect(await focusParam()).toBe("side");
      });

      test("keeps it on this device", async () => {
        expect(await page.evaluate(() => localStorage.getItem("work-focus"))).toBe("side");
      });

      describe("and the page is loaded again", () => {
        beforeEach(async () => {
          await page.goto(`http://127.0.0.1:${server!.port}/`);
          await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
        });

        test("opens on it", async () => {
          expect(await lit()).toBe("side");
        });

        test("puts it back in the address, so a copied link shares it", async () => {
          expect(await focusParam()).toBe("side");
        });
      });

      describe("and the hint is tapped", () => {
        beforeEach(async () => {
          await page.locator(".focus-hidden").click();
          await page.locator("#focus button.on", { hasText: /^All$/ }).waitFor();
        });

        test("shows everything again", async () => {
          expect(await waitingCount()).toBe("2");
        });

        test("takes the focus out of the address", async () => {
          expect(await focusParam()).toBeNull();
        });
      });
    });
  });

  // A switch renders once, and what it adds (the hint) must be fitted by that render: at some width the hint tips the
  // header into another layout, so every width from wide to narrow is tried. A resize fits the header by itself, so the
  // switches come after each one.
  describe("at every window width, after a switch", () => {
    let stale: string[];
    beforeEach(async () => {
      serve();
      await open();
      stale = [];
      for (let width = 1600; width >= 700; width -= 20) {
        await page.setViewportSize({ width, height: 900 });
        await choose("All");
        await choose("side");
        const was = await page.evaluate(() => {
          const header = document.querySelector("header")!;
          const shown = header.dataset.fit;
          (window as unknown as { fitHeader(): void }).fitHeader();
          return shown === header.dataset.fit ? null : `${innerWidth}px: ${shown}, not ${header.dataset.fit}`;
        });
        if (was) stale.push(was);
      }
    }, 30_000); // ~46 widths, two switches each: well past the 5s default

    test("leaves the header in the layout it fits", () => {
      expect(stale).toEqual([]);
    });
  });

  describe("on a factory's address, in a focus that hides it", () => {
    beforeEach(async () => {
      serve();
      await open("/?focus=side");
      await page.evaluate(() => (location.hash = "#factory=Checkout"));
      await page.locator("#factory-view .empty").waitFor();
    });

    test("says the factory is in another focus", async () => {
      expect(await page.locator("#factory-view .empty").innerText()).toStartWith("“Checkout” is in another focus.");
    });

    describe("when Show All is tapped", () => {
      beforeEach(async () => {
        await page.locator("#factory-view button", { hasText: "Show All" }).click();
        await page.locator("#focus button.on", { hasText: /^All$/ }).waitFor();
      });

      test("shows the factory", async () => {
        expect(await page.locator("#factory-view").innerText()).toContain("Basket totals");
      });
    });
  });

  describe("on the factory overview, in a focus that hides every factory", () => {
    beforeEach(async () => {
      serve();
      await open("/?focus=side");
      await page.evaluate(() => (location.hash = "#factory"));
      await page.locator(".fov-head").waitFor();
    });

    test("counts the factories other focuses have", async () => {
      expect(await page.locator(".fov-head span").innerText()).toBe("0 shown · 2 in other focuses");
    });

    describe("when Your moves is tapped", () => {
      beforeEach(async () => {
        await page.locator("#mode-moves").click({ timeout: 2000 }); // hidden, it fails here rather than at the hook timeout
        await page.waitForFunction(() => location.hash === "");
      });

      test("shows the focus's own moves", async () => {
        expect(await page.locator("#factory-view").isVisible()).toBe(false);
      });
    });

    describe("when Show All is tapped", () => {
      beforeEach(async () => {
        await page.locator(".fov-head button", { hasText: "Show All" }).click();
        await page.locator("#focus button.on", { hasText: /^All$/ }).waitFor();
      });

      test("lists every factory", async () => {
        expect(await page.locator(".frow").count()).toBe(2);
      });
    });
  });

  describe("opened from a link with ?focus=work", () => {
    beforeEach(async () => {
      serve();
      await open("/?focus=work");
    });

    test("opens on that focus", async () => {
      expect(await lit()).toBe("work");
    });

    test("keeps the focus in the address once paired", async () => {
      expect(await focusParam()).toBe("work");
    });
  });

  describe("on a server whose default is personal", () => {
    beforeEach(() => {
      serve({ fallback: "personal" });
    });

    describe("on a device that never chose", () => {
      beforeEach(async () => {
        await open();
      });

      test("opens on the server's default", async () => {
        expect(await lit()).toBe("personal");
      });

      test("leaves the default out of the address", async () => {
        expect(await focusParam()).toBeNull();
      });

      describe("and the page is loaded again", () => {
        beforeEach(async () => {
          await page.reload();
          await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
        });

        test("doesn't keep the default as its own choice", async () => {
          expect(await page.evaluate(() => localStorage.getItem("work-focus"))).toBeNull();
        });
      });
    });

    describe("on a device that chose All", () => {
      beforeEach(async () => {
        await open();
        await choose("All");
        await page.reload();
        await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
      });

      test("keeps All", async () => {
        expect(await lit()).toBe("All");
      });
    });
  });
});
