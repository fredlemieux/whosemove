// The god's-eye view in a real browser: what taps, keys and live updates do to it. What it draws is in
// gods-eye.ui.ts. Run with `bun run test:ui` (needs `bunx playwright install chromium` once).
import { beforeEach, describe, expect, test } from "bun:test";
import type { Locator } from "playwright";
import {
  address, BODY, CHECKOUT_HASH, classes, crumb, focused, IPAD_SIDE, node, nodesWith, open, openedOnMac, openedTabs, page, scale, served, update, world,
} from "./gods-eye.harness";

const PR_12 = "https://code.test/acme/app/pull/12";
const ticketUrl = (key: string) => `https://tracker.test/browse/${key}`;
const ticketView = () => page.locator(".ge-ticket");
const panel = () => page.locator(".ge-region");
const dock = () => page.locator(".ge-dock");
const find = () => page.locator("#ge-q");
const wave = (n: number) => page.locator(`.ge-wave[data-wave="${n}"]`);
const bay = (name: string) => page.locator(name === "Hold" ? ".ge-bay[data-hold]" : `.ge-bay[data-bay="${name}"]`);
const rowKeys = (within: string) => page.locator(`${within} .ge-row b`).allTextContents();
const camera = () => page.locator(".ge-stage").evaluate((el) => [Math.round(el.scrollLeft), Math.round(el.scrollTop)]);

/** Stops a real link from leaving the page, and notes where it would have gone. */
async function catchLinks() {
  await page.evaluate(() => {
    document.addEventListener("click", (e) => {
      const a = (e.target as Element).closest("a[target=_blank]") as HTMLAnchorElement | null;
      if (!a) return;
      e.preventDefault();
      (window as unknown as { followed?: string }).followed = a.href;
    }, { capture: true });
  });
}
const followed = () => page.evaluate(() => (window as unknown as { followed?: string }).followed);
/** Selects a ticket without going anywhere, by its dot on the critical path. */
const selectOnPath = (key: string) => page.locator(`.ge-chain button[data-sel="${key}"]`).click();
/** Opens a ticket's view by its ›. */
async function openTicketView(key: string) {
  await node(key).locator(".ge-open").click();
  await ticketView().waitFor();
}
const tapBody = (l: Locator) => l.tap({ position: BODY });

describe("clicking a node with a mouse", () => {
  beforeEach(async () => {
    await open();
    await catchLinks();
  });

  describe("whose ticket has a PR", () => {
    beforeEach(async () => {
      await node("CHK-2").click({ position: BODY });
      await page.locator("#toast:not([hidden])").filter({ hasText: "#12" }).waitFor();
    });

    test("opens the PR, the way Your moves does", () => {
      expect(openedOnMac).toEqual([PR_12]);
    });

    test("opens no ticket", async () => {
      expect(await openedTabs()).toEqual([]);
    });

    test("stays on the picture", async () => {
      expect(await address()).toBe(CHECKOUT_HASH);
    });
  });

  describe("whose ticket has no PR", () => {
    beforeEach(() => node("CHK-3").click({ position: BODY }));

    test("opens its ticket", async () => {
      expect(await openedTabs()).toEqual([ticketUrl("CHK-3")]);
    });

    test("opens no PR", () => {
      expect(openedOnMac).toEqual([]);
    });
  });

  describe("that is outside the factory", () => {
    beforeEach(() => node("PAY-1").click({ position: BODY }));

    test("opens its ticket", async () => {
      expect(await openedTabs()).toEqual([ticketUrl("PAY-1")]);
    });
  });

  describe("on its key, for a ticket with a PR", () => {
    beforeEach(() => node("CHK-2").locator(".ge-key").click());

    test("opens the ticket", async () => {
      expect(await followed()).toBe(ticketUrl("CHK-2"));
    });

    test("opens no PR", () => {
      expect(openedOnMac).toEqual([]);
    });
  });

  describe("on its key, when the ticket's address isn't a web one", () => {
    beforeEach(async () => {
      await update(() => {
        served("CHK-2").url = "ftp://tracker.test/CHK-2";
      });
      await node("CHK-2").locator(".ge-key").click();
      await page.locator("#toast:not([hidden])").filter({ hasText: "#12" }).waitFor();
    });

    test("does what a click on the card does", () => {
      expect(openedOnMac).toEqual([PR_12]);
    });
  });

  describe("on its ›", () => {
    beforeEach(() => openTicketView("CHK-3"));

    test("puts the ticket in the address", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });

    test("shows the ticket's view", async () => {
      expect(await ticketView().locator("h3").textContent()).toBe("Ticket CHK-3");
    });

    test("opens nothing outside", async () => {
      expect([...(await openedTabs()), ...openedOnMac]).toEqual([]);
    });
  });
});

describe("tapping a node on a touch screen", () => {
  beforeEach(async () => {
    await open({ touch: true, viewport: IPAD_SIDE });
    await catchLinks();
  });

  test("is on a screen that can't hover", async () => {
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
  });

  test("scrolls its stage the browser's own way", async () => {
    expect(await page.locator(".ge-stage").evaluate((el) => getComputedStyle(el).overflowX)).toBe("auto");
  });

  describe("once", () => {
    beforeEach(() => tapBody(node("CHK-2")));

    test("selects it", async () => {
      expect(await nodesWith("selected")).toEqual(["CHK-2"]);
    });

    test("lights what it waits on", async () => {
      expect(await nodesWith("up")).toEqual(["CHK-1"]);
    });

    test("lights what waits on it", async () => {
      expect(await nodesWith("down")).toEqual(["CHK-3", "CHK-4"]);
    });

    test("opens nothing", async () => {
      expect([...(await openedTabs()), ...openedOnMac]).toEqual([]);
    });

    test("docks the ticket, with its title", async () => {
      expect(await dock().locator(".ge-dtitle").textContent()).toBe("Payment form posts to the new service");
    });

    test("offers to open its PR from the dock", async () => {
      expect(await dock().locator("[data-go]").textContent()).toBe("Open PR #12 ↗");
    });

    describe("then again", () => {
      beforeEach(async () => {
        await tapBody(node("CHK-2"));
        await page.locator("#toast:not([hidden])").filter({ hasText: "#12" }).waitFor();
      });

      test("opens its PR", () => {
        expect(openedOnMac).toEqual([PR_12]);
      });
    });

    describe("then another node", () => {
      beforeEach(() => tapBody(node("CHK-5")));

      test("selects that one instead", async () => {
        expect(await nodesWith("selected")).toEqual(["CHK-5"]);
      });

      test("opens nothing", async () => {
        expect([...(await openedTabs()), ...openedOnMac]).toEqual([]);
      });
    });

    describe("then its key", () => {
      beforeEach(() => node("CHK-2").locator(".ge-key").tap());

      test("opens the ticket", async () => {
        expect(await followed()).toBe(ticketUrl("CHK-2"));
      });
    });

    describe("then the dock's Ticket view", () => {
      beforeEach(async () => {
        await dock().locator("[data-ticket]").tap();
        await ticketView().waitFor();
      });

      test("shows the ticket's view", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
      });
    });

    describe("then the empty picture", () => {
      beforeEach(() => page.locator(".ge-lane").first().tap({ position: { x: 300, y: 12 } }));

      test("selects nothing", async () => {
        expect(await nodesWith("selected")).toEqual([]);
      });

      test("puts the dock away", async () => {
        expect(await classes(dock())).not.toContain("on");
      });
    });
  });

  describe("on its ›, the first time", () => {
    beforeEach(async () => {
      await node("CHK-3").locator(".ge-open").tap();
      await ticketView().waitFor();
    });

    test("shows the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });
  });
});

describe("zooming", () => {
  beforeEach(() => open());

  describe("the Factory level", () => {
    test("ends the crumb at the factory", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2"]);
    });

    test("has no region panel", async () => {
      expect(await classes(panel())).not.toContain("on");
    });

    test("dims nothing", async () => {
      expect(await classes(world())).not.toContain("dim");
    });
  });

  describe("into a wave, by its heading", () => {
    let whole: number;

    beforeEach(async () => {
      whole = await scale();
      await wave(2).click();
    });

    test("adds the wave to the crumb", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "Wave 2"]);
    });

    test("zooms in", async () => {
      expect(await scale()).toBeGreaterThan(whole);
    });

    test("marks the wave's tickets", async () => {
      expect(await nodesWith("member")).toEqual(["CHK-2", "CHK-6"]);
    });

    test("dims the rest", async () => {
      expect(await classes(world())).toContain("dim");
    });

    test("names the wave in its panel", async () => {
      expect(await panel().locator("h3").evaluate((h) => h.firstChild?.textContent)).toBe("Wave 2");
    });

    test("lists who holds up the most first", async () => {
      expect((await rowKeys(".ge-region"))[0]).toBe("CHK-2");
    });

    test("presses the wave's heading", async () => {
      expect(await classes(wave(2))).toContain("on");
    });

    describe("then the heading again", () => {
      beforeEach(() => wave(2).click());

      test("goes back to the whole factory", async () => {
        expect(await crumb()).toEqual(["Factory", "Checkout v2"]);
      });

      test("zooms back out", async () => {
        expect(await scale()).toBe(whole);
      });
    });

    describe("then the panel's close", () => {
      beforeEach(() => panel().locator(".ge-x").click());

      test("goes back to the whole factory", async () => {
        expect(await classes(panel())).not.toContain("on");
      });
    });

    describe("then Escape", () => {
      beforeEach(() => page.keyboard.press("Escape"));

      test("goes back to the whole factory", async () => {
        expect(await crumb()).toEqual(["Factory", "Checkout v2"]);
      });
    });

    describe("then the back arrow", () => {
      beforeEach(() => page.locator(".fback").click());

      test("goes back to the whole factory, not the overview", async () => {
        expect(await crumb()).toEqual(["Factory", "Checkout v2"]);
      });
    });

    describe("then another wave", () => {
      beforeEach(() => wave(3).click());

      test("moves to that wave", async () => {
        expect(await nodesWith("member")).toEqual(["CHK-3"]);
      });
    });

    describe("then a ticket in its panel", () => {
      beforeEach(async () => {
        await panel().locator('.ge-row[data-ticket="CHK-6"]').first().click();
        await ticketView().waitFor();
      });

      test("opens that ticket's view", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-6`);
      });
    });
  });

  describe("into a station, by its bay", () => {
    beforeEach(() => bay("Review").click({ position: { x: 8, y: 8 } }));

    test("adds the station to the crumb", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "Review"]);
    });

    test("marks the tickets at that station", async () => {
      expect(await nodesWith("member")).toEqual(["CHK-2"]);
    });

    test("says the station is a human gate", async () => {
      expect(await panel().locator(".ge-eye").first().textContent()).toBe("Station · human gate");
    });

    test("presses the bay", async () => {
      expect(await classes(bay("Review"))).toContain("on");
    });
  });

  describe("into the Hold bay", () => {
    beforeEach(() => bay("Hold").click({ position: { x: 8, y: 8 } }));

    test("marks the held tickets", async () => {
      expect(await nodesWith("member")).toEqual(["CHK-7", "CHK-8"]);
    });

    test("says why each is held", async () => {
      expect(await panel().locator('.ge-row[data-ticket="CHK-7"] em').textContent()).toBe("Waiting on the legal wording");
    });
  });
});

describe("a ticket's view", () => {
  describe("for a ticket on the line", () => {
    beforeEach(async () => {
      await open();
      await openTicketView("CHK-2");
    });

    test("ends the crumb at the ticket", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "CHK-2"]);
    });

    test("puts the picture away", async () => {
      expect(await page.locator(".ge-plate").isVisible()).toBe(false);
    });

    test("puts the HUD away", async () => {
      expect(await page.locator(".ge-hud").isVisible()).toBe(false);
    });

    test("says the ticket's state and station", async () => {
      expect(await ticketView().locator(".ge-t1 .ge-pill").first().textContent()).toBe("In review · Review");
    });

    test("says it's on the critical path", async () => {
      expect(await ticketView().locator(".ge-pill.critical").count()).toBe(1);
    });

    test("says whose move it is", async () => {
      expect(await ticketView().locator(".ge-whose b").textContent()).toBe("A person");
    });

    test("says why", async () => {
      expect(await ticketView().locator(".ge-whose small").textContent()).toBe("Review is a human gate");
    });

    test("links its key to the ticket", async () => {
      expect(await ticketView().locator(".ge-t1 a.ge-key").getAttribute("href")).toBe(ticketUrl("CHK-2"));
    });

    test("draws every station of the line", async () => {
      expect(await ticketView().locator(".ge-stop b").allTextContents()).toEqual(["Build", "Review", "Merge"]);
    });

    test("marks the station it's at", async () => {
      expect(await ticketView().locator(".ge-stop.now b").allTextContents()).toEqual(["Review"]);
    });

    test("marks the stations it's through", async () => {
      expect(await ticketView().locator(".ge-stop.past b").allTextContents()).toEqual(["Build"]);
    });

    test("marks a station that is a human gate", async () => {
      expect(await ticketView().locator(".ge-stop.gate b").allTextContents()).toEqual(["Review"]);
    });

    test("lists what it needs", async () => {
      expect(await rowKeys(".ge-needs")).toEqual(["CHK-1"]);
    });

    test("lists what it unblocks", async () => {
      expect(await rowKeys(".ge-frees")).toEqual(["CHK-3"]);
    });

    test("counts what it unblocks, direct and downstream", async () => {
      expect(await ticketView().locator(".ge-frees .ge-eye").textContent()).toBe("Unblocks · 1 direct, 2 downstream");
    });

    test("lists its PRs", async () => {
      expect(await ticketView().locator(".ge-pr b").allTextContents()).toEqual(["#12"]);
    });

    test("says how a PR's checks stand", async () => {
      expect(await ticketView().locator(".ge-pr .ge-check").allTextContents()).toEqual(["CI green", "in review"]);
    });

    test("lists its agents", async () => {
      expect(await ticketView().locator(".ge-agent span").allTextContents()).toEqual(["Payment form"]);
    });

    test("draws no level below the ticket", async () => {
      expect(await ticketView().locator(".ge-agent .ge-open, .ge-agent [data-ticket]").count()).toBe(0);
    });

    describe("once its PR is tapped", () => {
      beforeEach(async () => {
        await ticketView().locator(".ge-pr").click();
        await page.locator("#toast:not([hidden])").filter({ hasText: "#12" }).waitFor();
      });

      test("opens the PR", () => {
        expect(openedOnMac).toEqual([PR_12]);
      });
    });

    describe("once its agent is tapped", () => {
      beforeEach(async () => {
        await ticketView().locator(".ge-agent").click();
        await page.locator("#toast:not([hidden])").waitFor();
      });

      test("brings that agent forward", () => {
        expect(focused).toEqual(["WS-1"]);
      });
    });

    describe("once a ticket it unblocks is tapped", () => {
      beforeEach(async () => {
        await ticketView().locator('.ge-frees .ge-row[data-ticket="CHK-3"]').click();
        await page.locator(".fcrumb b").filter({ hasText: "CHK-3" }).waitFor();
      });

      test("moves to that ticket's view", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
      });
    });

    describe("once the back arrow is tapped", () => {
      beforeEach(async () => {
        await page.locator(".fback").click();
        await page.locator(".ge-plate").waitFor();
      });

      test("returns to the picture's address", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });

      test("puts the ticket's view away", async () => {
        expect(await ticketView().isVisible()).toBe(false);
      });

      test("leaves the ticket selected in the picture", async () => {
        expect(await nodesWith("selected")).toEqual(["CHK-2"]);
      });
    });

    describe("once Escape is pressed", () => {
      beforeEach(async () => {
        await page.keyboard.press("Escape");
        await page.locator(".ge-plate").waitFor();
      });

      test("returns to the picture", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });
    });
  });

  describe("for a held ticket", () => {
    beforeEach(async () => {
      await open();
      await openTicketView("CHK-7");
    });

    test("names who is holding it", async () => {
      expect(await ticketView().locator(".ge-whose b").textContent()).toBe("Sam Lee");
    });

    test("gives the hold's reason", async () => {
      expect(await ticketView().locator(".ge-hold").textContent()).toBe("HeldWaiting on the legal wording");
    });

    test("says it has no PR", async () => {
      expect(await ticketView().locator(".ge-work .ge-none").first().textContent()).toBe("No PR yet.");
    });
  });

  describe("zoomed into from a wave, then left", () => {
    beforeEach(async () => {
      await open();
      await wave(2).click();
      await panel().locator('.ge-row[data-ticket="CHK-6"]').first().click();
      await ticketView().waitFor();
      await page.locator(".fback").click();
      await page.locator(".ge-plate").waitFor();
    });

    test("is back at the wave", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "Wave 2"]);
    });
  });
});

describe("the Great Scott handoff", () => {
  describe("with a tool that has a page for tickets", () => {
    beforeEach(async () => {
      await open({ tool: "ticket" });
      await openTicketView("CHK-2");
    });

    test("offers to open the ticket in the tool", async () => {
      expect(await ticketView().locator(".ge-handoff-open").allTextContents()).toEqual(["Open in Great Scott ›"]);
    });

    describe("once tapped", () => {
      beforeEach(async () => {
        await ticketView().locator(".ge-handoff-open").click();
        await page.waitForFunction(() => (window as unknown as { openedTabs: string[] }).openedTabs.length > 0);
      });

      test("opens the tool's page for this factory and ticket", async () => {
        expect(await openedTabs()).toEqual(["http://127.0.0.1:4777/#run=Checkout%20v2&ticket=CHK-2"]);
      });
    });
  });

  describe("with a tool that has no page for tickets", () => {
    beforeEach(async () => {
      await open({ tool: "plain" });
      await openTicketView("CHK-2");
    });

    test("offers no handoff", async () => {
      expect(await ticketView().locator(".ge-handoff").count()).toBe(0);
    });
  });

  describe("with no tool", () => {
    beforeEach(async () => {
      await open();
      await openTicketView("CHK-2");
    });

    test("offers no handoff", async () => {
      expect(await ticketView().locator(".ge-handoff").count()).toBe(0);
    });
  });
});

describe("the / search", () => {
  beforeEach(() => open());

  describe("once / is pressed", () => {
    beforeEach(() => page.keyboard.press("/"));

    test("puts the caret in the search box", async () => {
      expect(await find().evaluate((el) => el === document.activeElement)).toBe(true);
    });

    test("types no slash into it", async () => {
      expect(await find().inputValue()).toBe("");
    });

    describe("and a key is typed", () => {
      beforeEach(() => page.keyboard.type("chk-6"));

      test("marks the ticket with that key", async () => {
        expect(await nodesWith("hit")).toEqual(["CHK-6"]);
      });

      test("counts the matches", async () => {
        expect(await page.locator(".ge-findcount").textContent()).toBe("1 · ↵");
      });

      describe("then Enter", () => {
        beforeEach(() => page.keyboard.press("Enter"));

        test("selects that ticket", async () => {
          expect(await nodesWith("selected")).toEqual(["CHK-6"]);
        });

        test("empties the search box", async () => {
          expect(await find().inputValue()).toBe("");
        });

        test("stops marking matches", async () => {
          expect(await classes(world())).not.toContain("searching");
        });
      });

      describe("then Escape", () => {
        beforeEach(() => page.keyboard.press("Escape"));

        test("empties the search box", async () => {
          expect(await find().inputValue()).toBe("");
        });

        test("selects nothing", async () => {
          expect(await nodesWith("selected")).toEqual([]);
        });
      });
    });

    describe("and part of a title is typed, then Enter", () => {
      beforeEach(async () => {
        await page.keyboard.type("receipt email");
        await page.keyboard.press("Enter");
      });

      test("selects the ticket with that title", async () => {
        expect(await nodesWith("selected")).toEqual(["CHK-5"]);
      });
    });

    describe("and something no ticket has is typed", () => {
      beforeEach(() => page.keyboard.type("zzz"));

      test("says there are none", async () => {
        expect(await page.locator(".ge-findcount").textContent()).toBe("none");
      });
    });
  });
});

describe("a live update", () => {
  describe("while zoomed into a wave with a ticket selected", () => {
    let zoom: number;
    let where: number[];

    beforeEach(async () => {
      await open({ viewport: IPAD_SIDE });
      await selectOnPath("CHK-3");
      await wave(3).click();
      await node("CHK-3").evaluate((el) => ((el as HTMLElement & { kept?: boolean }).kept = true));
      zoom = await scale();
      where = await camera();
      await update(() => {
        served("CHK-5").title = "Receipt email is sent twice";
      });
    });

    test("draws what changed", async () => {
      expect(await node("CHK-5").locator(".ge-title").textContent()).toBe("Receipt email is sent twice");
    });

    test("keeps the zoom level", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "Wave 3"]);
    });

    test("keeps the zoom", async () => {
      expect(await scale()).toBe(zoom);
    });

    test("keeps the camera", async () => {
      expect(await camera()).toEqual(where);
    });

    test("keeps the selected ticket", async () => {
      expect(await nodesWith("selected")).toEqual(["CHK-3"]);
    });

    test("keeps its links lit", async () => {
      expect(await nodesWith("up")).toEqual(["CHK-1", "CHK-2"]);
    });

    test("keeps a ticket's own element", async () => {
      expect(await node("CHK-3").evaluate((el) => (el as HTMLElement & { kept?: boolean }).kept)).toBe(true);
    });

    test("is zoomed in, so there was a camera to keep", () => {
      expect(where[0]! + where[1]!).toBeGreaterThan(0);
    });
  });

  describe("that changes a ticket's state", () => {
    beforeEach(async () => {
      await open();
      await update(() => {
        served("CHK-5").state = "building";
      });
    });

    test("reclasses its node", async () => {
      expect(await classes(node("CHK-5"))).toContain("s-building");
    });

    test("takes it out of Start next", async () => {
      expect(await page.locator(".ge-tile.next .ge-it b").allTextContents()).toEqual(["CHK-10"]);
    });
  });

  describe("that takes a ticket away", () => {
    beforeEach(async () => {
      await open();
      await selectOnPath("CHK-4");
      await update((s) => {
        const view = s.features[0]!;
        view.cards = view.cards.filter((c) => c.key !== "CHK-4");
        view.criticalPath = view.criticalPath.filter((k) => k !== "CHK-4");
      });
    });

    test("takes its node away", async () => {
      expect(await node("CHK-4").count()).toBe(0);
    });

    test("selects nothing in its place", async () => {
      expect(await nodesWith("selected")).toEqual([]);
    });
  });

  describe("that takes away the wave zoomed into", () => {
    let whole: number;

    beforeEach(async () => {
      await open();
      whole = await scale();
      await wave(4).click();
      await update((s) => {
        const view = s.features[0]!;
        view.cards = view.cards.filter((c) => c.key !== "CHK-4");
        view.criticalPath = view.criticalPath.filter((k) => k !== "CHK-4");
      });
    });

    test("puts the wave's panel away", async () => {
      expect(await classes(panel())).not.toContain("on");
    });

    test("ends the crumb at the factory again", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2"]);
    });

    test("zooms back out", async () => {
      expect(await scale()).toBe(whole);
    });

    test("dims nothing", async () => {
      expect(await classes(world())).not.toContain("dim");
    });
  });

  describe("while a mouse is on a node", () => {
    beforeEach(async () => {
      await open();
      await node("CHK-3").hover({ position: BODY });
      await update(() => {
        served("CHK-5").title = "Receipt email is sent twice";
      });
    });

    test("keeps that ticket lit", async () => {
      expect(await nodesWith("me")).toEqual(["CHK-3"]);
    });
  });

  describe("while a ticket's view is open", () => {
    beforeEach(async () => {
      await open({ hash: `${CHECKOUT_HASH}&ticket=CHK-2` });
      await ticketView().waitFor();
      await update(() => {
        served("CHK-2").title = "Payment form posts twice";
      });
    });

    test("stays on the ticket", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "CHK-2"]);
    });

    test("draws what changed", async () => {
      expect(await ticketView().locator("h3").textContent()).toBe("Payment form posts twice");
    });
  });
});
