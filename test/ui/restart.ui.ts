// The header's "Restart work serve" and "Update" buttons in a real browser, against the real routes: what each asks
// of the server, how the page comes back once a new server answers, and the What's new panel it then shows once.
// Run with `bun run test:ui`.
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
let updates: number;
let boots: number;
let opening: Opening;

interface Opening {
  /** What the header offers: a restart into a version already installed, or an update to install first. */
  offers?: "restart" | "update";
  /** Whether the server can restart, and so update, itself. */
  canRestart?: boolean;
  /** Whether the server comes back after it goes. */
  comesBack?: boolean;
  /** How the server's update goes: it finds a version, finds none, or can't and says why. */
  update?: boolean | string;
  /** What the server says changed: from its first start, or only once it has been restarted. */
  whatsNew?: "from the start" | "after the restart";
}
const CHANGES = { version: "abc123", added: [{ text: "A what's new panel", pr: 21 }], fixed: [{ text: "The port is let go before the copy takes it" }] };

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

/** A server as `opening` describes it; once `restarted` it has nothing more to offer. */
function start(port: number, restarted = false) {
  const { offers = "restart", canRestart = true, comesBack = true, update = true, whatsNew } = opening;
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => SNAPSHOT,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: 0, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    runOpen: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    boot: `boot-${++boots}`,
    update: () => (restarted ? null : offers === "restart" ? { kind: "restart" } : { kind: "update", behind: 3 }),
    whatsNew: whatsNew === "from the start" || (whatsNew === "after the restart" && restarted) ? CHANGES : null,
    ...(canRestart && {
      restart: () => {
        restarts++;
        // As the real server does: the reply goes first, then the server, and a new one takes the same port.
        setTimeout(() => {
          const was = server!.port!;
          server!.stop(true);
          if (comesBack) setTimeout(() => (server = start(was, true)), AWAY_MS);
        }, 50);
      },
      updateNow: async () => {
        updates++;
        if (typeof update === "string") throw new Error(update);
        return update;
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

async function open(o: Opening = {}) {
  restarts = updates = boots = 0;
  opening = o;
  server = start(0);
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
}

const button = () => page.locator("#update");
const panel = () => page.locator("#whats-new");
/** Marks the page, so a page loaded afresh can be told from it. */
const markPage = () => page.evaluate(() => ((window as unknown as { oldPage: boolean }).oldPage = true));
const pageIsNew = () => page.evaluate(() => !("oldPage" in window));
/** Presses the header's button and waits for the new server's page, which no longer offers it. */
async function pressAndComeBack() {
  await markPage();
  await button().click();
  await button().waitFor({ state: "hidden" });
  await page.locator("#dot.on").waitFor();
}

describe("Restart work serve", () => {
  describe("on a server with a new version installed", () => {
    beforeEach(() => open());

    test("offers the restart", async () => {
      expect(await button().textContent()).toBe("⬆ Restart work serve");
    });
  });

  describe("once pressed, while the server is away", () => {
    beforeEach(async () => {
      await open({ comesBack: false });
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
      await pressAndComeBack();
    });

    test("loads the new server's page", async () => {
      expect(await pageIsNew()).toBe(true);
    });

    test("is connected again", async () => {
      expect(await page.locator("#dot").getAttribute("class")).toContain("on");
    });

    test("stops offering the restart", async () => {
      expect(await button().isVisible()).toBe(false);
    });
  });

  describe("on a second device, when someone else restarts the server", () => {
    let other: Page;

    beforeEach(async () => {
      await open();
      other = await browser.newPage();
      await other.goto(`http://127.0.0.1:${server!.port}/#token=${TOKEN}`);
      await other.locator("#update").waitFor();
      await other.evaluate(() => ((window as unknown as { oldPage: boolean }).oldPage = true));
      await pressAndComeBack();
      await other.locator("#update").waitFor({ state: "hidden" });
    });

    afterEach(() => other.close());

    test("loads the new server's page too", async () => {
      expect(await other.evaluate(() => !("oldPage" in window))).toBe(true);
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

describe("Update", () => {
  describe("on a server with a newer version to install", () => {
    beforeEach(() => open({ offers: "update" }));

    test("offers the update", async () => {
      expect(await button().textContent()).toBe("⬆ Update");
    });
  });

  describe("once pressed, when the update installs", () => {
    beforeEach(async () => {
      await open({ offers: "update" });
      await pressAndComeBack();
    });

    test("installs the update on the server", () => {
      expect(updates).toBe(1);
    });

    test("restarts the server into it", () => {
      expect(restarts).toBe(1);
    });

    test("loads the new server's page", async () => {
      expect(await pageIsNew()).toBe(true);
    });
  });

  describe("once pressed, when the install can't be updated", () => {
    const WHY = 'Not updating: the install is on branch "wip", not "main". Switch back, then run work update.';

    beforeEach(async () => {
      await open({ offers: "update", update: WHY });
      await button().click();
      await page.locator("#toast:not([hidden])").waitFor();
    });

    test("says why", async () => {
      expect(await page.locator("#toast").textContent()).toBe(WHY);
    });

    test("doesn't restart the server", () => {
      expect(restarts).toBe(0);
    });

    test("offers the update again", async () => {
      expect(await button().textContent()).toBe("⬆ Update");
    });

    test("can be pressed again", async () => {
      expect(await button().isDisabled()).toBe(false);
    });
  });

  describe("once pressed, when there is nothing new after all", () => {
    beforeEach(async () => {
      await open({ offers: "update", update: false });
      await button().click();
      await page.locator("#toast:not([hidden])").waitFor();
    });

    test("says it is already up to date", async () => {
      expect(await page.locator("#toast").textContent()).toBe("Already up to date");
    });

    test("doesn't restart the server", () => {
      expect(restarts).toBe(0);
    });
  });

  describe("on a server that can't update itself, once pressed", () => {
    beforeEach(async () => {
      await open({ offers: "update", canRestart: false });
      await button().click();
    });

    test("says how to update it by hand", async () => {
      expect(await page.locator("#toast").textContent()).toBe("3 new commits: on your Mac, run work update, then restart work serve");
    });
  });
});

describe("What's new", () => {
  describe("on a server that changed nothing a person would notice", () => {
    beforeEach(() => open());

    test("isn't shown", async () => {
      expect(await panel().isVisible()).toBe(false);
    });
  });

  describe("after a restart into a new version", () => {
    beforeEach(async () => {
      await open({ whatsNew: "after the restart" });
      await pressAndComeBack();
      await panel().waitFor();
    });

    test("is shown", async () => {
      expect(await panel().isVisible()).toBe(true);
    });

    test("lists what's new, with its PR", async () => {
      expect(await panel().locator("ul.added li").allTextContents()).toEqual(["A what's new panel #21"]);
    });

    test("lists what's fixed", async () => {
      expect(await panel().locator("ul.fixed li").allTextContents()).toEqual(["The port is let go before the copy takes it"]);
    });

    test("heads the two groups New and Fixed", async () => {
      expect(await panel().locator("h3").allTextContents()).toEqual(["New", "Fixed"]);
    });

    describe("until it's dismissed", () => {
      beforeEach(async () => {
        await page.reload();
        await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
      });

      test("is still there after a reload", async () => {
        expect(await panel().isVisible()).toBe(true);
      });
    });

    describe("once dismissed", () => {
      beforeEach(() => page.locator("#whats-new-close").click());

      test("goes", async () => {
        expect(await panel().isVisible()).toBe(false);
      });

      test("remembers the version it showed", async () => {
        expect(await page.evaluate(() => localStorage.getItem("work-whats-new"))).toBe(CHANGES.version);
      });

      describe("and the page is loaded again", () => {
        beforeEach(async () => {
          await page.reload();
          await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
        });

        test("doesn't come back", async () => {
          expect(await panel().isVisible()).toBe(false);
        });
      });
    });
  });

  describe("on a device that has already seen this version", () => {
    beforeEach(async () => {
      await open({ whatsNew: "from the start" });
      await page.evaluate((v) => localStorage.setItem("work-whats-new", v), CHANGES.version);
      await page.reload();
      await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
    });

    test("isn't shown", async () => {
      expect(await panel().isVisible()).toBe(false);
    });
  });
});
