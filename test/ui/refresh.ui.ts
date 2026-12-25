// The Refresh now button in a real browser, against the real routes. Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import type { Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const READ = "2026-12-01T12:00:00.000Z";
const REREAD = "2026-12-01T12:07:00.000Z";

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
let reads: number;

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

/** Serves an empty dashboard, with or without a server that can refresh on demand, and opens it. */
async function open(canRefresh: boolean) {
  reads = 0;
  const snapshot: Snapshot = { schemaVersion: 4, generatedAt: READ, items: [], reviewRequests: [], needs: [], myPrs: [], sessions: [], features: [], errors: [] };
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
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
  page = await browser.newPage({ timezoneId: "UTC", locale: "en-GB" });
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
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
