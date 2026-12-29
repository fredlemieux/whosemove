// The "Restart work serve" button in a real browser, against the real routes: what it asks of the server, and how
// the page comes back once a new server answers. Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import type { Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const SNAPSHOT: Snapshot = { schemaVersion: 4, generatedAt: "2026-12-01T12:00:00.000Z", items: [], reviewRequests: [], needs: [], myPrs: [], sessions: [], features: [], errors: [] };
/** How long the stand-in server is away between stopping and answering again. */
const AWAY_MS = 300;

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;
let restarts: number;
/** Whether the server comes back after it is asked to restart. */
let comesBack: boolean;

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

/** A server with a new version installed, until it has been restarted. `canRestart` is whether it can do that itself. */
function start(port: number, canRestart: boolean, restarted = false) {
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => SNAPSHOT,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: 0, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    update: () => (restarted ? null : { kind: "restart" }),
    ...(canRestart && {
      restart: () => {
        restarts++;
        // As the real server does: the reply goes first, then the server, and a new one takes the same port.
        setTimeout(() => {
          const was = server!.port!;
          server!.stop(true);
          if (comesBack) setTimeout(() => (server = start(was, true, true)), AWAY_MS);
        }, 50);
      },
    }),
  };
  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
}

async function open({ canRestart = true, back = true } = {}) {
  restarts = 0;
  comesBack = back;
  server = start(0, canRestart);
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await button().waitFor();
}

const button = () => page.locator("#update");

describe("Restart work serve", () => {
  describe("on a server with a new version installed", () => {
    beforeEach(() => open());

    test("offers the restart", async () => {
      expect(await button().textContent()).toBe("⬆ Restart work serve");
    });
  });

  describe("once pressed, while the server is away", () => {
    beforeEach(async () => {
      await open({ back: false });
      await button().click();
      await page.locator("#dot:not(.on)").waitFor();
    });

    test("asks the server to restart", () => {
      expect(restarts).toBe(1);
    });

    test("says it is restarting", async () => {
      expect(await button().textContent()).toBe("Restarting…");
    });

    test("can't be pressed again", async () => {
      expect(await button().isDisabled()).toBe(true);
    });
  });

  describe("once pressed, when the new server answers", () => {
    beforeEach(async () => {
      await open();
      await page.evaluate(() => ((window as unknown as { oldPage: boolean }).oldPage = true));
      await button().click();
      await button().waitFor({ state: "hidden" });
    });

    test("loads the new server's page", async () => {
      expect(await page.evaluate(() => "oldPage" in window)).toBe(false);
    });

    test("is connected again", async () => {
      await page.locator("#dot.on").waitFor();
      expect(await page.locator("#dot").getAttribute("class")).toContain("on");
    });

    test("stops offering the restart", async () => {
      expect(await button().isVisible()).toBe(false);
    });
  });

  describe("on a server that can't restart itself, once pressed", () => {
    beforeEach(async () => {
      await open({ canRestart: false });
      await button().click();
    });

    test("says how to restart it by hand", async () => {
      expect(await page.locator("#toast").textContent()).toBe("work was updated: on your Mac, stop work serve (Ctrl+C) and run it again");
    });

    test("leaves the button as it was", async () => {
      expect(await button().textContent()).toBe("⬆ Restart work serve");
    });
  });
});
