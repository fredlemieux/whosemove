// The orbit chart in a real browser: what hovers, taps and keys do to it, how it drifts, and what a live update
// keeps. Its toggle and what it draws are in orbit.ui.ts. Run with `bun run test:ui` (needs
// `bunx playwright install chromium` once).
import { beforeEach, describe, expect, test } from "bun:test";
import { address, BESIDE_KEY, CHECKOUT_HASH, classes, crumb, IPAD_SIDE, node, open, openedOnMac, openedTabs, page, PHONE, planet, served, sky, token, update } from "./gods-eye.harness";

const ticketUrl = (key: string) => `https://tracker.test/browse/${key}`;
const ticketView = () => page.locator(".ge-ticket");
const panel = () => page.locator(".ge-region");
const dock = () => page.locator(".ge-dock");
const find = () => page.locator("#ge-q");
const body = (key: string) => planet(key).locator(".go-body");
const numeral = (wave: number) => page.locator(`.go-wave[data-wave="${wave}"]`);
const link = (from: string, to: string) => page.locator(`.go-edge[data-from="${from}"][data-to="${to}"]`);
const stroke = (from: string, to: string) => link(from, to).evaluate((el) => getComputedStyle(el).stroke);
const pauseButton = () => page.locator(".go-pause");
const drift = () => sky().getAttribute("data-drift");
const place = (key: string) => planet(key).getAttribute("transform");
/** Opens a tool from the header's Tools button, as a tap on it, then on the tool, does. */
async function pickTool(name: string) {
  await page.locator("#tools-open").click();
  await page.locator("#jump .jump-opt", { hasText: name }).click();
}
/** Waits until the rings have carried a planet on from where it is now: proof that the drift is running. */
async function drifting(key = "CHK-5") {
  const before = await place(key);
  await page.waitForFunction(([k, was]) => document.querySelector(`.go-planet[data-key="${k}"]`)?.getAttribute("transform") !== was, [key, before] as const, { timeout: 5000 });
}
/** Waits for the chart to say its drift is in `state`. */
const driftIs = (state: string) => page.locator(`.go-sky[data-drift="${state}"]`).waitFor({ state: "attached" });
/** The keys of the planets and comets carrying a class, in key order. */
const planetsWith = (cls: string) =>
  page.locator(`.go-sky .go-planet.${cls}`).evaluateAll((els) => els.map((e) => (e as SVGElement).dataset.key!).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
/** Selects a ticket without going anywhere, by its dot on the critical path. */
const selectOnPath = (key: string) => page.locator(`.ge-chain button[data-sel="${key}"]`).click();
const orbit = { viewport: IPAD_SIDE, picture: "orbit" } as const;

describe("hovering a planet with a mouse", () => {
  beforeEach(async () => {
    await open(orbit);
    await body("CHK-3").hover();
    await page.waitForTimeout(120); // the lights fade in, however briefly
  });

  test("lights the chart", async () => {
    expect(await classes(sky())).toContain("lit");
  });

  test("marks the planet under the pointer", async () => {
    expect(await planetsWith("me")).toEqual(["CHK-3"]);
  });

  test("lights everything it waits on, however far upstream", async () => {
    expect(await planetsWith("up")).toEqual(["CHK-1", "CHK-2"]);
  });

  test("lights everything that waits on it", async () => {
    expect(await planetsWith("down")).toEqual(["CHK-4"]);
  });

  test("draws the way upstream in blue", async () => {
    expect(await stroke("CHK-2", "CHK-3")).toBe(await token("--hl-up"));
  });

  test("draws the way downstream in violet", async () => {
    expect(await stroke("CHK-3", "CHK-4")).toBe(await token("--hl-down"));
  });

  test("lights the same ticket's token on the line", async () => {
    await body("CHK-2").hover();
    expect(await page.locator(".ge-tok.me").allTextContents()).toEqual(["CHK-2"]);
  });

  test("selects nothing", async () => {
    expect(await planetsWith("selected")).toEqual([]);
  });

  test("offers its ›", async () => {
    expect(await planet("CHK-3").locator(".go-open").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  });

  describe("then leaving it", () => {
    beforeEach(() => page.mouse.move(4, 4));

    test("puts the lights out", async () => {
      expect(await classes(sky())).not.toContain("lit");
    });
  });
});

describe("hovering a comet with a mouse", () => {
  beforeEach(async () => {
    await open(orbit);
    await body("PAY-1").hover();
  });

  test("lights the ticket it holds up", async () => {
    expect(await planetsWith("down")).toEqual(["CHK-8"]);
  });
});

describe("clicking a planet with a mouse", () => {
  beforeEach(() => open(orbit));

  describe("whose ticket has a PR", () => {
    beforeEach(async () => {
      await body("CHK-2").click();
      await ticketView().waitFor();
    });

    test("shows the ticket's view, as its god's-eye card does", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });

    test("opens no PR", () => {
      expect(openedOnMac).toEqual([]);
    });
  });

  describe("whose ticket has no PR", () => {
    beforeEach(async () => {
      await body("CHK-3").click();
      await ticketView().waitFor();
    });

    test("shows the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });
  });

  describe("that is a comet", () => {
    beforeEach(() => body("PAY-1").click());

    test("opens the outside ticket", async () => {
      expect(await openedTabs()).toEqual([ticketUrl("PAY-1")]);
    });
  });

  describe("on its ›", () => {
    beforeEach(async () => {
      await body("CHK-3").hover();
      await planet("CHK-3").locator(".go-open").click();
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });

    test("opens neither a PR nor a tab", async () => {
      expect([...openedOnMac, ...(await openedTabs())]).toEqual([]);
    });

    test("shows the same ticket view god's-eye does", async () => {
      expect(await ticketView().locator("h3").textContent()).toBe("Ticket CHK-3");
    });

    test("takes the chart off the page", async () => {
      expect(await sky().isVisible()).toBe(false);
    });

    describe("then Escape", () => {
      beforeEach(async () => {
        await page.keyboard.press("Escape");
        await sky().waitFor();
      });

      test("comes back to the orbit chart", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });

      test("still has the ticket selected", async () => {
        expect(await planetsWith("selected")).toEqual(["CHK-3"]);
      });
    });
  });
});

describe("tapping a planet with a finger", () => {
  beforeEach(async () => {
    await open({ ...orbit, touch: true });
    await body("CHK-2").tap();
  });

  describe("once", () => {
    test("selects it", async () => {
      expect(await planetsWith("selected")).toEqual(["CHK-2"]);
    });

    test("lights what it waits on", async () => {
      expect(await planetsWith("up")).toEqual(["CHK-1"]);
    });

    test("lights what waits on it", async () => {
      expect(await planetsWith("down")).toEqual(["CHK-3", "CHK-4"]);
    });

    test("goes nowhere yet", () => {
      expect(openedOnMac).toEqual([]);
    });

    test("shows the ticket in the dock", async () => {
      expect(await dock().locator(".ge-dtitle").textContent()).toBe("Payment form posts to the new service");
    });
  });

  describe("twice", () => {
    beforeEach(async () => {
      await body("CHK-2").tap();
      await ticketView().waitFor();
    });

    test("shows the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });
  });

  describe("then its › in the chart", () => {
    beforeEach(async () => {
      await planet("CHK-2").locator(".go-open").tap();
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });
  });

  describe("then Ticket view in the dock", () => {
    beforeEach(async () => {
      await dock().locator("[data-ticket]").tap();
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });
  });

  describe("then another planet", () => {
    beforeEach(() => body("CHK-5").tap());

    test("selects that one instead", async () => {
      expect(await planetsWith("selected")).toEqual(["CHK-5"]);
    });
  });

  describe("then the empty sky", () => {
    beforeEach(() => sky().tap({ position: { x: 6, y: 6 } }));

    test("lets go of it", async () => {
      expect(await planetsWith("selected")).toEqual([]);
    });

    test("puts the dock away", async () => {
      expect(await classes(dock())).not.toContain("on");
    });
  });

  describe("then God's-eye", () => {
    beforeEach(() => page.locator('[data-picture="gods-eye"]').tap());

    test("has the same ticket selected on its card", async () => {
      expect(await classes(node("CHK-2"))).toContain("selected");
    });
  });
});

describe("the orbit chart at a ticket's address", () => {
  beforeEach(async () => {
    await open({ ...orbit, hash: `${CHECKOUT_HASH}&ticket=CHK-5` });
    await ticketView().waitFor();
  });

  test("shows the ticket's view", async () => {
    expect(await ticketView().locator("h3").textContent()).toBe("Receipt email is sent on payment");
  });

  describe("on the way back out", () => {
    beforeEach(async () => {
      await page.locator(".fback").click();
      await sky().waitFor();
    });

    test("has that ticket's planet selected", async () => {
      expect(await planetsWith("selected")).toEqual(["CHK-5"]);
    });
  });
});

describe("the keyboard on the orbit chart", () => {
  beforeEach(() => open(orbit));

  describe("Enter on a planet", () => {
    beforeEach(async () => {
      await planet("CHK-3").focus();
      await page.keyboard.press("Enter");
      await ticketView().waitFor();
    });

    test("shows the ticket's view, as a click does", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });
  });

  describe("Tab from a planet, past its key", () => {
    beforeEach(async () => {
      await planet("CHK-3").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
    });

    test("reaches its ›", async () => {
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Ticket view for CHK-3");
    });

    test("shows the › it has reached", async () => {
      await page.waitForTimeout(120); // it fades in, however briefly
      expect(await planet("CHK-3").locator(".go-open").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    });

    describe("then Enter", () => {
      beforeEach(async () => {
        await page.keyboard.press("Enter");
        await ticketView().waitFor();
      });

      test("opens the ticket's view", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
      });

      test("opens no tab, as Enter on the planet would", async () => {
        expect(await openedTabs()).toEqual([]);
      });
    });

    describe("then Space", () => {
      beforeEach(async () => {
        await page.keyboard.press("Space");
        await ticketView().waitFor();
      });

      test("opens the ticket's view", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
      });
    });
  });

  describe("Enter on a ring's numeral", () => {
    beforeEach(async () => {
      await numeral(2).focus();
      await page.keyboard.press("Enter");
    });

    test("opens that wave's panel", async () => {
      expect(await panel().locator("h3").textContent()).toContain("Wave 2");
    });
  });

  describe("a search", () => {
    beforeEach(async () => {
      await page.keyboard.press("/");
      await find().fill("receipt email");
    });

    test("marks the planets that match", async () => {
      expect(await planetsWith("hit")).toEqual(["CHK-5"]);
    });

    test("dims the rest of the sky", async () => {
      expect(await classes(sky())).toContain("searching");
    });

    describe("then Enter", () => {
      beforeEach(() => page.keyboard.press("Enter"));

      test("selects the first match", async () => {
        expect(await planetsWith("selected")).toEqual(["CHK-5"]);
      });
    });
  });
});

describe("a region of the orbit chart", () => {
  beforeEach(() => open(orbit));

  describe("picked by a ring's numeral", () => {
    beforeEach(() => numeral(2).click());

    test("opens that wave's panel", async () => {
      expect(await panel().locator("h3").textContent()).toContain("Wave 2");
    });

    test("keeps that wave's planets bright", async () => {
      expect(await planetsWith("member")).toEqual(["CHK-2", "CHK-6"]);
    });

    test("dims the rest", async () => {
      expect(await classes(sky())).toContain("dim");
    });

    test("marks the numeral", async () => {
      expect(await classes(numeral(2))).toContain("on");
    });

    test("says where you are in the crumb", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "Wave 2"]);
    });

    test("keeps the chart clear of the panel", async () => {
      const [limb, side] = await Promise.all([page.locator(".go-limb").last().boundingBox(), panel().boundingBox()]);
      expect(limb!.x + limb!.width).toBeLessThanOrEqual(side!.x);
    });

    describe("then Escape", () => {
      beforeEach(() => page.keyboard.press("Escape"));

      test("closes the panel", async () => {
        expect(await classes(panel())).not.toContain("on");
      });

      test("unmarks the numeral", async () => {
        expect(await classes(numeral(2))).not.toContain("on");
      });
    });
  });

  describe("picked by a station's bay", () => {
    beforeEach(() => page.locator('.ge-bay[data-bay="Review"]').click());

    test("keeps that station's planets bright", async () => {
      expect(await planetsWith("member")).toEqual(["CHK-2"]);
    });
  });

  describe("picked by the Hold bay", () => {
    beforeEach(() => page.locator(".ge-bay[data-hold] .ge-bayname").click());

    test("keeps the eclipsed planets bright", async () => {
      expect(await planetsWith("member")).toEqual(["CHK-7", "CHK-8"]);
    });
  });
});

describe("a tile's ticket on the orbit chart", () => {
  beforeEach(async () => {
    await open(orbit);
    await page.locator('.ge-tile.next [data-sel="CHK-5"]').click({ position: BESIDE_KEY });
  });

  test("opens that ticket's view", async () => {
    expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-5`);
  });
});

describe("the orbit's drift", () => {
  describe("for a reader who hasn't asked for less motion", () => {
    beforeEach(() => open({ ...orbit, motion: true }));

    test("is on", async () => {
      expect(await drift()).toBe("on");
    });

    test("offers a pause button", async () => {
      expect(await pauseButton().textContent()).toBe("Pause drift");
    });

    test("carries a planet round its ring", async () => {
      const before = await place("CHK-5");
      await drifting();
      expect(await place("CHK-5")).not.toBe(before);
    });

    test("leaves a comet where it is, while the planets move", async () => {
      const before = await place("PAY-1");
      await drifting();
      expect(await place("PAY-1")).toBe(before);
    });

    describe("once paused", () => {
      beforeEach(async () => {
        await drifting(); // it was moving, so standing still is the pause's doing
        await pauseButton().click();
      });

      test("says so on the chart", async () => {
        expect(await drift()).toBe("paused");
      });

      test("marks the button as pressed", async () => {
        expect(await pauseButton().getAttribute("aria-pressed")).toBe("true");
      });

      test("turns the button into Resume", async () => {
        expect(await pauseButton().textContent()).toBe("Resume drift");
      });

      test("holds every planet still", async () => {
        const before = await place("CHK-5");
        await page.waitForTimeout(500);
        expect(await place("CHK-5")).toBe(before);
      });

      test("selects nothing", async () => {
        expect(await planetsWith("selected")).toEqual([]);
      });

      describe("and resumed", () => {
        beforeEach(() => pauseButton().click());

        test("drifts again", async () => {
          expect(await drift()).toBe("on");
        });

        test("carries the planets on", async () => {
          await drifting();
          expect(await drift()).toBe("on");
        });
      });
    });

    describe("while a planet is under the pointer", () => {
      beforeEach(async () => {
        await drifting(); // it was moving, so standing still is the pointer's doing
        await body("CHK-5").hover({ force: true });
        await driftIs("held");
      });

      test("is held", async () => {
        expect(await drift()).toBe("held");
      });

      test("doesn't move the planet out from under it", async () => {
        const before = await place("CHK-5");
        await page.waitForTimeout(500);
        expect(await place("CHK-5")).toBe(before);
      });

      describe("and after the pointer leaves", () => {
        beforeEach(() => page.mouse.move(4, 4));

        test("drifts again", async () => {
          expect(await drift()).toBe("on");
        });
      });
    });

    describe("while a planet has the keyboard's focus", () => {
      let before: string | null;

      beforeEach(async () => {
        await drifting();
        await planet("CHK-5").focus();
        await driftIs("held");
        before = await place("CHK-5");
        await page.waitForTimeout(400);
      });

      test("doesn't move the planet out from under its focus ring", async () => {
        expect(await place("CHK-5")).toBe(before);
      });

      test("selects nothing", async () => {
        expect(await planetsWith("selected")).toEqual([]);
      });

      describe("and after the focus leaves the chart", () => {
        beforeEach(() => find().focus());

        test("drifts again", async () => {
          await drifting();
          expect(await drift()).toBe("on");
        });
      });
    });

    describe("while a ticket is selected", () => {
      beforeEach(() => selectOnPath("CHK-3"));

      test("is held", async () => {
        expect(await drift()).toBe("held");
      });
    });

    describe("while a ticket's view is open", () => {
      beforeEach(async () => {
        await page.evaluate((hash) => (location.hash = hash), `${CHECKOUT_HASH}&ticket=CHK-5`);
        await ticketView().waitFor();
      });

      test("is held", async () => {
        expect(await drift()).toBe("held");
      });
    });

    describe("while the tab is left behind", () => {
      let before: string | null;

      beforeEach(async () => {
        await drifting();
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await driftIs("held");
        before = await place("CHK-5");
        await page.waitForTimeout(400);
      });

      test("stops redrawing it", async () => {
        expect(await place("CHK-5")).toBe(before);
      });
    });

    describe("while God's-eye is the picture", () => {
      beforeEach(() => page.locator('[data-picture="gods-eye"]').click());

      test("is held", async () => {
        expect(await drift()).toBe("held");
      });
    });
  });

  describe("behind a tool's tab, which hides the factory and leaves it on the page", () => {
    let before: string | null;

    beforeEach(async () => {
      await open({ ...orbit, motion: true, tool: "tab" });
      await drifting();
      await pickTool("Great Scott");
      await driftIs("held");
      before = await place("CHK-5");
      await page.waitForTimeout(400);
    });

    test("is still on the page, out of sight", async () => {
      expect(await sky().isHidden()).toBe(true);
    });

    test("stops redrawing the chart", async () => {
      expect(await place("CHK-5")).toBe(before);
    });

    describe("once the tool is put away", () => {
      beforeEach(async () => {
        await pickTool("Great Scott");
        await driftIs("on");
      });

      test("drifts again", async () => {
        await drifting();
        expect(await place("CHK-5")).not.toBe(before);
      });
    });
  });

  describe("once something else takes the picture's place", () => {
    /** How many times the chart has stopped listening for the tab being left behind. */
    const letGo = () => page.evaluate(() => (window as unknown as { letGo: number }).letGo);

    beforeEach(async () => {
      await open({ ...orbit, motion: true });
      await drifting();
      await page.evaluate(() => {
        const w = window as unknown as { letGo: number };
        w.letGo = 0;
        const remove = document.removeEventListener.bind(document);
        document.removeEventListener = (type: string, ...rest: [EventListener]) => {
          if (type === "visibilitychange") w.letGo++;
          remove(type, ...rest);
        };
      });
    });

    describe("the overview of every factory", () => {
      beforeEach(async () => {
        await page.evaluate(() => (location.hash = "#factory"));
        await sky().waitFor({ state: "detached" });
      });

      test("stops listening to the page", async () => {
        expect(await letGo()).toBe(1);
      });

      describe("and the factory is opened again", () => {
        beforeEach(async () => {
          await page.evaluate((hash) => (location.hash = hash), CHECKOUT_HASH);
          await sky().waitFor();
        });

        test("drifts again", async () => {
          await drifting();
          expect(await drift()).toBe("on");
        });

        test("hasn't let go a second time", async () => {
          expect(await letGo()).toBe(1);
        });
      });
    });

    describe("a phone's wave board", () => {
      beforeEach(async () => {
        await page.setViewportSize(PHONE);
        await page.locator(".waves").waitFor();
      });

      test("stops listening to the page", async () => {
        expect(await letGo()).toBe(1);
      });

      describe("and the window is wide again", () => {
        beforeEach(async () => {
          await page.setViewportSize(IPAD_SIDE);
          await sky().waitFor();
        });

        test("drifts again", async () => {
          await drifting();
          expect(await drift()).toBe("on");
        });
      });
    });
  });

  describe("for a reader who asked for less motion", () => {
    beforeEach(() => open(orbit));

    test("is off", async () => {
      expect(await drift()).toBe("off");
    });

    test("has no pause button, with nothing to pause", async () => {
      expect(await pauseButton().isVisible()).toBe(false);
    });

    test("leaves every planet where the layout put it", async () => {
      const before = await place("CHK-5");
      await page.waitForTimeout(500);
      expect(await place("CHK-5")).toBe(before);
    });
  });
});

describe("a live update to the orbit chart", () => {
  describe("with a ticket selected", () => {
    beforeEach(async () => {
      await open(orbit);
      await selectOnPath("CHK-3");
      await planet("CHK-3").evaluate((el) => ((el as SVGElement & { kept?: boolean }).kept = true));
      await update(() => {
        served("CHK-5").title = "Receipt email is sent twice";
      });
    });

    test("draws what changed", async () => {
      expect(await planet("CHK-5").locator(".go-title").textContent()).toBe("Receipt email is sent…");
    });

    test("keeps the selected ticket", async () => {
      expect(await planetsWith("selected")).toEqual(["CHK-3"]);
    });

    test("keeps its links lit", async () => {
      expect(await planetsWith("up")).toEqual(["CHK-1", "CHK-2"]);
    });

    test("keeps a ticket's own element", async () => {
      expect(await planet("CHK-3").evaluate((el) => (el as SVGElement & { kept?: boolean }).kept)).toBe(true);
    });

    test("stays on the orbit chart", async () => {
      expect(await sky().isVisible()).toBe(true);
    });
  });

  describe("that changes the selected ticket itself", () => {
    beforeEach(async () => {
      await open(orbit);
      await selectOnPath("CHK-3");
      await update(() => {
        served("CHK-3").state = "building";
      });
    });

    test("redraws it in its new state", async () => {
      expect(await classes(planet("CHK-3"))).toContain("s-building");
    });

    test("keeps it selected", async () => {
      expect(await planetsWith("selected")).toEqual(["CHK-3"]);
    });
  });

  describe("that holds a ticket", () => {
    beforeEach(async () => {
      await open(orbit);
      await update(() => {
        served("CHK-5").state = "held";
      });
    });

    test("eclipses its planet", async () => {
      expect(await planet("CHK-5").locator(".go-shadow").count()).toBe(1);
    });
  });

  describe("that takes a ticket away", () => {
    beforeEach(async () => {
      await open(orbit);
      await update((s) => {
        const factory = s.features[0]!;
        factory.cards = factory.cards.filter((c) => c.key !== "CHK-10");
      });
    });

    test("takes its planet away", async () => {
      expect(await planet("CHK-10").count()).toBe(0);
    });

    test("leaves the others", async () => {
      expect(await planet("CHK-9").count()).toBe(1);
    });
  });

  describe("that takes the outside blocker away", () => {
    beforeEach(async () => {
      await open(orbit);
      await update((s) => {
        const factory = s.features[0]!;
        factory.outside = [];
        served("CHK-8").blockedBy = [];
      });
    });

    test("takes its comet away", async () => {
      expect(await planet("PAY-1").count()).toBe(0);
    });

    test("takes its link away", async () => {
      expect(await link("PAY-1", "CHK-8").count()).toBe(0);
    });
  });
});
