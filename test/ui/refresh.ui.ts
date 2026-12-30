// The Refresh now button in a real browser, against the real routes. Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import type { ServerWebSocket } from "bun";
import type { SessionSource } from "../../src/adapters/types";
import { buildFeature } from "../../src/features";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import type { ReadClock } from "../../src/serve/refresh";
import type { FeatureView, Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const READ = "2026-12-01T12:00:00.000Z";
const REREAD = "2026-12-01T12:07:00.000Z";

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
let reads: number;
let sockets: ServerWebSocket<unknown>[];

const SECOND = 1_000;
const CHECKOUT = "Checkout v2";
/** A factory of one ticket, enough for the page to open it. */
const FACTORY: FeatureView = buildFeature({
  name: CHECKOUT,
  tickets: [{ key: "CHK-1", title: "Ticket CHK-1", status: "To Do", statusCategory: "new", url: "https://tracker.test/browse/CHK-1" }],
  links: [],
}, [], []);
/** The ports read a minute apart and due in 45s; the factory five minutes apart and due in 4 minutes; nothing being read. */
const clockOf = (over: Partial<ReadClock> = {}): ReadClock => ({
  ports: { intervalMs: 60 * SECOND, dueInMs: 45 * SECOND },
  features: { [CHECKOUT]: { intervalMs: 300 * SECOND, dueInMs: 240 * SECOND } },
  reading: { ports: false, features: [] },
  ...over,
});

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

/** Serves an empty dashboard, with or without a server that can refresh on demand, and opens it: at `hash`, with `clock` for its timed reads. */
async function open(canRefresh: boolean, o: { clock?: ReadClock; hash?: string } = {}) {
  reads = 0;
  sockets = [];
  const snapshot: Snapshot = { schemaVersion: 4, generatedAt: READ, items: [], reviewRequests: [], needs: [], myPrs: [], sessions: [], features: [FACTORY], errors: [] };
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: 0, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    runOpen: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    ...(canRefresh && { refreshNow: async () => (reads++, REREAD) }),
    ...(o.clock && { clock: () => o.clock! }),
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: {
      open: (ws) => {
        sockets.push(ws);
        ws.send(JSON.stringify({ type: "state", ...state(deps) }));
      },
      message: () => {},
    },
  });
  // Wide enough for the full header: narrower layouts show the Refresh button as its icon alone.
  page = await browser.newPage({ timezoneId: "UTC", locale: "en-GB", viewport: { width: 1920, height: 1080 } });
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}${o.hash ?? ""}`);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
}

describe("Refresh now", () => {
  describe("on a server that can refresh on demand", () => {
    beforeEach(() => open(true));

    test("shows the button", async () => {
      expect(await page.locator("#refresh").isVisible()).toBe(true);
    });

    describe("once pressed", () => {
      beforeEach(async () => {
        await page.locator("#refresh").click();
        await page.locator("#refresh:not(.busy)").waitFor();
      });

      test("reads every source again", () => {
        expect(reads).toBe(1);
      });

      test("shows the time of the new read", async () => {
        expect(await page.locator("#updated").textContent()).toBe("12:07");
      });
    });
  });

  describe("on a server that can't", () => {
    beforeEach(() => open(false));

    test("hides the button", async () => {
      expect(await page.locator("#refresh").isVisible()).toBe(false);
    });
  });
});

/** Tells the page a read started or ended, as the server does. */
const sendClock = (clock: ReadClock, generatedAt = READ) => sockets.forEach((ws) => ws.send(JSON.stringify({ type: "clock", clock, generatedAt })));
const drainMs = () => page.locator("#refresh").evaluate((b) => b.style.getPropertyValue("--drain-ms"));
const drainDelay = () => page.locator("#refresh").evaluate((b) => Number.parseFloat(b.style.getPropertyValue("--drain-delay")));
const isDraining = () => page.locator("#refresh").evaluate((b) => b.classList.contains("draining"));

describe("The Refresh button between reads", () => {
  describe("on Your moves, with the ports read every minute and due in 45s", () => {
    beforeEach(() => open(true, { clock: clockOf() }));

    test("drains", async () => {
      expect(await isDraining()).toBe(true);
    });

    test("drains over the ports' minute", async () => {
      expect(await drainMs()).toBe("60000ms");
    });

    test("starts a quarter drained, since 15s of the minute have gone", async () => {
      expect(await drainDelay()).toBeCloseTo(-15_000, -3);
    });

    test("can be pressed", async () => {
      expect(await page.locator("#refresh").isEnabled()).toBe(true);
    });
  });

  describe("with the ports read every 10 seconds", () => {
    beforeEach(() => open(true, { clock: clockOf({ ports: { intervalMs: 10 * SECOND, dueInMs: 5 * SECOND } }) }));

    test("doesn't drain: under 20 seconds it would only flicker", async () => {
      expect(await isDraining()).toBe(false);
    });
  });

  describe("on a server that sends no clock", () => {
    beforeEach(() => open(true));

    test("doesn't drain", async () => {
      expect(await isDraining()).toBe(false);
    });
  });

  describe("with a factory open", () => {
    beforeEach(async () => {
      await open(true, { clock: clockOf(), hash: "&factory=Checkout%20v2" });
      await page.locator("#refresh.draining").waitFor();
    });

    test("drains over the factory's five minutes, not the ports' minute", async () => {
      expect(await drainMs()).toBe("300000ms");
    });
  });
});

describe("The Refresh button during a timed read", () => {
  describe("of the ports, on Your moves", () => {
    beforeEach(async () => {
      await open(true, { clock: clockOf() });
      sendClock(clockOf({ reading: { ports: true, features: [] } }));
      await page.locator("#refresh.busy").waitFor();
    });

    test("can't be pressed", async () => {
      expect(await page.locator("#refresh").isEnabled()).toBe(false);
    });

    test("stops draining", async () => {
      expect(await isDraining()).toBe(false);
    });

    test("says it's reading", async () => {
      expect(await page.locator("#refresh .reading").isVisible()).toBe(true);
    });

    describe("once the read ends, having changed nothing", () => {
      beforeEach(async () => {
        sendClock(clockOf({ ports: { intervalMs: 60 * SECOND, dueInMs: 60 * SECOND } }), REREAD);
        await page.locator("#refresh:not(.busy)").waitFor();
      });

      test("shows the time of that read", async () => {
        expect(await page.locator("#updated").textContent()).toBe("12:07");
      });

      test("starts draining again from full", async () => {
        expect(await drainDelay()).toBeCloseTo(0, -3);
      });
    });
  });

  describe("of a factory, on Your moves", () => {
    beforeEach(async () => {
      await open(true, { clock: clockOf() });
      sendClock(clockOf({ reading: { ports: false, features: [CHECKOUT] } }), REREAD);
      await page.locator("#updated", { hasText: "12:07" }).waitFor();
    });

    test("leaves the button alone: it stands for the ports here", async () => {
      expect(await page.locator("#refresh").isEnabled()).toBe(true);
    });
  });

  describe("of a factory, on that factory's page", () => {
    beforeEach(async () => {
      await open(true, { clock: clockOf(), hash: "&factory=Checkout%20v2" });
      sendClock(clockOf({ reading: { ports: false, features: [CHECKOUT] } }));
      await page.locator("#refresh.busy").waitFor();
    });

    test("can't be pressed", async () => {
      expect(await page.locator("#refresh").isEnabled()).toBe(false);
    });
  });
});
