// The god's-eye view in a real browser: what it draws. Its taps, zoom and search are in gods-eye-moves.ui.ts, and
// its live updates in gods-eye-live.ui.ts. Run with `bun run test:ui` (needs `bunx playwright install chromium` once).
import { beforeEach, describe, expect, test } from "bun:test";
import {
  address, BESIDE_KEY, BODY, CHECKOUT_HASH, classes, crumb, DESKTOP, edge, IPAD_SIDE, IPAD_UPRIGHT, node, nodesWith, open, overflow, page, PHONE, PHONE_SIDE, token, UNSIZED, world,
} from "./gods-eye.harness";

const shows = (selector: string) => page.locator(selector).isVisible();
const count = (selector: string) => page.locator(selector).count();
const texts = (selector: string) => page.locator(selector).allTextContents();
const box = async (key: string) => (await node(key).boundingBox())!;
/** Where two nodes are, read in one go so the picture can't settle between the two. */
const boxes = (a: string, b: string) =>
  page.evaluate(([x, y]) => [x, y].map((k) => document.querySelector(`.ge-node[data-key="${k}"]`)!.getBoundingClientRect().toJSON()) as { x: number; y: number; right: number; bottom: number }[], [a, b]);
const pressed = (cards: "keys" | "titles") => page.locator(`[data-cards="${cards}"]`).getAttribute("aria-pressed");
const remembered = () => page.evaluate(() => localStorage.getItem("whosemove.cards"));
const tile = (name: "who" | "stuck" | "next" | "path") => page.locator(`.ge-tile.${name}`);
const bay = (name: string) => page.locator(name === "Hold" ? ".ge-bay[data-hold]" : `.ge-bay[data-bay="${name}"]`);

describe("a factory's view", () => {
  describe("on a desktop", () => {
    beforeEach(() => open({ viewport: DESKTOP }));

    test("is the god's-eye picture", async () => {
      expect(await shows(".ge-plate")).toBe(true);
    });

    test("has no wave board", async () => {
      expect(await count(".waves")).toBe(0);
    });
  });

  describe("on an iPad upright", () => {
    beforeEach(() => open({ viewport: IPAD_UPRIGHT }));

    test("is the god's-eye picture", async () => {
      expect(await shows(".ge-plate")).toBe(true);
    });
  });

  describe("on a phone", () => {
    beforeEach(() => open({ viewport: PHONE }));

    test("is the wave board", async () => {
      expect(await shows(".waves")).toBe(true);
    });

    test("has no god's-eye picture", async () => {
      expect(await count(".ge-plate")).toBe(0);
    });
  });

  describe("on a phone on its side", () => {
    beforeEach(() => open({ viewport: PHONE_SIDE }));

    test("is the wave board", async () => {
      expect(await shows(".waves")).toBe(true);
    });
  });

  describe("once a desktop window is made as narrow as a phone", () => {
    beforeEach(async () => {
      await open({ viewport: DESKTOP });
      await page.setViewportSize(PHONE);
      await page.locator(".waves").waitFor();
    });

    test("becomes the wave board", async () => {
      expect(await count(".ge-plate")).toBe(0);
    });

    describe("and wide again", () => {
      beforeEach(async () => {
        await page.setViewportSize(DESKTOP);
        await page.locator(".ge-plate").waitFor();
      });

      test("becomes the god's-eye picture", async () => {
        expect(await count(".waves")).toBe(0);
      });
    });
  });
});

describe("the god's-eye picture", () => {
  beforeEach(() => open());

  test("heads a column for each wave", async () => {
    expect(await page.locator("button.ge-wave").evaluateAll((hs) => hs.map((h) => [...h.childNodes].filter((n) => n.nodeName !== "SMALL").map((n) => n.textContent).join("")))).toEqual(["Wave 1", "Wave 2", "Wave 3", "Wave 4"]);
  });

  test("counts a wave's tickets and points", async () => {
    expect(await page.locator('.ge-wave[data-wave="1"] small').textContent()).toBe("6 tickets · 16 pt");
  });

  test("puts a later wave further right", async () => {
    const [earlier, later] = await boxes("CHK-2", "CHK-3");
    expect(later!.x).toBeGreaterThan(earlier!.right);
  });

  test("gives each group a lane", async () => {
    expect(await page.locator(".ge-lane span").evaluateAll((ls) => ls.map((l) => l.firstChild?.textContent))).toEqual(["Payments", "Receipts"]);
  });

  test("puts a later lane lower", async () => {
    const [upper, lower] = await boxes("CHK-1", "CHK-5");
    expect(lower!.y).toBeGreaterThan(upper!.bottom);
  });

  test("heads a column for tickets outside the factory", async () => {
    expect(await texts("span.ge-wave")).toEqual(["Outside"]);
  });

  test("puts an outside ticket left of the first wave", async () => {
    const [outside, first] = await boxes("PAY-1", "CHK-1");
    expect(outside!.right).toBeLessThan(first!.x);
  });

  test("draws a node for every ticket, outside ones too", async () => {
    expect(await count(".ge-node")).toBe(11);
  });

  test("draws a line for every link", async () => {
    expect(await count(".ge-edge")).toBe(5);
  });
});

describe("a ticket's node", () => {
  beforeEach(() => open());

  const STATES = [["CHK-1", "s-done"], ["CHK-2", "s-in-review"], ["CHK-3", "s-blocked"], ["CHK-5", "s-ready"], ["CHK-7", "s-held"], ["CHK-9", "s-needs-you"]] as const;
  for (const [key, state] of STATES) {
    test(`is classed ${state} for a ticket in that state`, async () => {
      expect(await classes(node(key))).toContain(state);
    });
  }

  test("draws its mark in its state's colour", async () => {
    const stateColour = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.className = "s-needs-you";
      probe.style.color = "var(--sc)";
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(await node("CHK-9").locator(".ge-glyph").evaluate((el) => getComputedStyle(el).color)).toBe(stateColour);
  });

  test("badges the station the ticket is at", async () => {
    expect(await node("CHK-2").locator(".ge-station").textContent()).toBe("Review");
  });

  test("badges a held ticket as held", async () => {
    expect(await node("CHK-7").locator(".ge-station").textContent()).toBe("Held");
  });

  test("has no station badge before the ticket is on the line", async () => {
    expect(await node("CHK-5").locator(".ge-station").count()).toBe(0);
  });

  test("counts what a blocked ticket waits on", async () => {
    expect(await node("CHK-3").locator(".ge-glyph text").textContent()).toBe("1");
  });

  test("counts what a ticket in another state still waits on", async () => {
    expect(await node("CHK-8").locator(".ge-wait").textContent()).toBe("+1");
  });

  test("shows the points of a sized ticket", async () => {
    expect(await node("CHK-2").locator(".ge-pts").textContent()).toBe("5 pt");
  });

  test("shows no points for an unsized ticket", async () => {
    expect(await node("CHK-10").locator(".ge-pts").count()).toBe(0);
  });

  test("marks a ticket outside the factory", async () => {
    expect(await classes(node("PAY-1"))).toContain("outside");
  });

  test("says an outside ticket is still open", async () => {
    expect(await node("PAY-1").locator(".ge-sub").textContent()).toBe("outside · open");
  });
});

describe("the critical path", () => {
  describe("in a factory whose heaviest chain is another one", () => {
    beforeEach(() => open());

    test("marks its tickets", async () => {
      expect(await nodesWith("critical")).toEqual(["CHK-2", "CHK-3", "CHK-4"]);
    });

    test("marks the links between them", async () => {
      expect(await classes(edge("CHK-2", "CHK-3"))).toContain("critical");
    });

    test("leaves a link off the path unmarked", async () => {
      expect(await classes(edge("CHK-1", "CHK-2"))).not.toContain("critical");
    });

    test("draws its links in the critical colour", async () => {
      expect(await edge("CHK-2", "CHK-3").evaluate((p) => getComputedStyle(p).stroke)).toBe(await token("--st-critical"));
    });

    test("marks the tickets of the heaviest chain", async () => {
      expect(await nodesWith("heavy")).toEqual(["CHK-5", "CHK-6"]);
    });

    test("marks the heaviest chain's links", async () => {
      expect(await classes(edge("CHK-5", "CHK-6"))).toContain("heaviest");
    });

    test("dots the heaviest chain's links", async () => {
      expect(await edge("CHK-5", "CHK-6").evaluate((p) => getComputedStyle(p).strokeDasharray)).not.toBe("none");
    });

    test("marks a link from an open ticket outside as holding", async () => {
      expect(await classes(edge("PAY-1", "CHK-8"))).toContain("holding");
    });

    test("names the heaviest chain in the legend", async () => {
      expect(await count(".ge-legend .ge-lg.heaviest")).toBe(1);
    });
  });

  describe("in a factory with no sizes", () => {
    beforeEach(() => open({ graph: UNSIZED }));

    test("marks no heaviest chain", async () => {
      expect(await nodesWith("heavy")).toEqual([]);
    });

    test("leaves the heaviest chain out of the legend", async () => {
      expect(await count(".ge-legend .ge-lg.heaviest")).toBe(0);
    });
  });
});

describe("pointing a mouse at a node", () => {
  beforeEach(async () => {
    await open();
    await node("CHK-3").hover({ position: BODY });
  });

  test("lights the picture", async () => {
    expect(await classes(world())).toContain("lit");
  });

  test("marks the ticket itself", async () => {
    expect(await nodesWith("me")).toEqual(["CHK-3"]);
  });

  test("marks everything upstream of it", async () => {
    expect(await nodesWith("up")).toEqual(["CHK-1", "CHK-2"]);
  });

  test("marks everything downstream of it", async () => {
    expect(await nodesWith("down")).toEqual(["CHK-4"]);
  });

  test("dims a ticket it has nothing to do with", async () => {
    await page.waitForTimeout(350); // it fades
    expect(Number(await node("CHK-5").evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(0.5);
  });

  test("draws an upstream link in the upstream colour", async () => {
    await page.waitForTimeout(350); // the colour eases in
    expect(await edge("CHK-2", "CHK-3").evaluate((p) => getComputedStyle(p).stroke)).toBe(await token("--hl-up"));
  });

  test("draws a downstream link in the downstream colour", async () => {
    await page.waitForTimeout(350);
    expect(await edge("CHK-3", "CHK-4").evaluate((p) => getComputedStyle(p).stroke)).toBe(await token("--hl-down"));
  });

  test("selects nothing", async () => {
    expect(await nodesWith("selected")).toEqual([]);
  });

  describe("then away from it", () => {
    beforeEach(() => page.locator(".fcrumb").hover());

    test("puts the lights out", async () => {
      expect(await classes(world())).not.toContain("lit");
    });
  });
});

describe("Keys | Titles", () => {
  describe("on a device that hasn't chosen", () => {
    beforeEach(() => open());

    test("starts on Titles", async () => {
      expect(await pressed("titles")).toBe("true");
    });

    test("shows each ticket's title", async () => {
      expect(await node("CHK-2").locator(".ge-title").textContent()).toBe("Payment form posts to the new service");
    });

    test("keeps a title to two lines", async () => {
      expect(await node("CHK-2").locator(".ge-title").evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe("2");
    });

    describe("once Keys is tapped", () => {
      let wide: number;

      beforeEach(async () => {
        wide = (await box("CHK-2")).width;
        await page.locator('[data-cards="keys"]').click();
      });

      test("presses Keys", async () => {
        expect(await pressed("keys")).toBe("true");
      });

      test("hides the titles", async () => {
        expect(await node("CHK-2").locator(".ge-title").isVisible()).toBe(false);
      });

      test("still shows the keys", async () => {
        expect(await node("CHK-2").locator(".ge-key").textContent()).toBe("CHK-2");
      });

      test("makes the cards narrower", async () => {
        expect((await box("CHK-2")).width).toBeLessThan(wide);
      });

      test("remembers the choice on this device", async () => {
        expect(await remembered()).toBe("keys");
      });

      describe("and the page is loaded again", () => {
        beforeEach(async () => {
          await page.reload();
          await node("CHK-2").waitFor();
        });

        test("is still on Keys", async () => {
          expect(await pressed("keys")).toBe("true");
        });

        test("still hides the titles", async () => {
          expect(await node("CHK-2").locator(".ge-title").isVisible()).toBe(false);
        });
      });

      describe("and Titles is tapped", () => {
        beforeEach(() => page.locator('[data-cards="titles"]').click());

        test("shows the titles again", async () => {
          expect(await node("CHK-2").locator(".ge-title").isVisible()).toBe(true);
        });

        test("remembers that instead", async () => {
          expect(await remembered()).toBe("titles");
        });
      });
    });
  });

  describe("on a device that chose Keys", () => {
    beforeEach(() => open({ cards: "keys" }));

    test("starts on Keys", async () => {
      expect(await pressed("keys")).toBe("true");
    });
  });
});

describe("the HUD", () => {
  describe("in a factory with sizes", () => {
    beforeEach(() => open());

    describe("Whose move", () => {
      test("lists the tickets waiting on me or on a person", async () => {
        expect(await texts(".ge-tile.who .ge-it b")).toEqual(["CHK-7", "CHK-9", "CHK-2"]);
      });

      test("counts them", async () => {
        expect(await tile("who").locator("h5 em").textContent()).toBe("3 tickets waiting on a person");
      });

      test("names the person and says why", async () => {
        expect(await tile("who").locator('.ge-it[data-sel="CHK-7"] small').textContent()).toBe("Sam Lee · Waiting on the legal wording");
      });

      test("says when it's me", async () => {
        expect(await tile("who").locator('.ge-it[data-sel="CHK-9"] small').textContent()).toStartWith("You · ");
      });

      test("leaves out a ticket waiting on the factory", async () => {
        expect(await tile("who").locator('.ge-it[data-sel="CHK-5"]').count()).toBe(0);
      });
    });

    describe("Stuck", () => {
      test("lists the held tickets", async () => {
        expect(await texts(".ge-tile.stuck .ge-held b")).toEqual(["CHK-7", "CHK-8"]);
      });

      test("says why a ticket is held", async () => {
        expect(await tile("stuck").locator('.ge-held[data-sel="CHK-8"] small').textContent()).toBe("waits on PAY-1");
      });

      test("buckets the blocked tickets by how far away they are", async () => {
        expect(await tile("stuck").locator(".ge-blocked").textContent()).toBe("3 blocked: 3 one away · 0 two · 0 more");
      });
    });

    describe("Start next", () => {
      test("ranks the ready tickets by how many they free", async () => {
        expect(await texts(".ge-tile.next .ge-it b")).toEqual(["CHK-5", "CHK-10"]);
      });

      test("says how many each frees", async () => {
        expect(await tile("next").locator('.ge-it[data-sel="CHK-5"] small').textContent()).toBe("frees 1");
      });
    });

    describe("Critical path", () => {
      test("counts its tickets", async () => {
        expect(await tile("path").locator(".ge-pathlen").textContent()).toBe("3 tickets");
      });

      test("adds up its points", async () => {
        expect(await tile("path").locator(".ge-pathpts").textContent()).toBe(" · 10 pt");
      });

      test("has a dot for each ticket, in order", async () => {
        expect(await tile("path").locator(".ge-chain button").evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.sel))).toEqual(["CHK-2", "CHK-3", "CHK-4"]);
      });

      test("gives the heaviest chain's points when it's a different chain", async () => {
        expect(await tile("path").locator(".ge-heaviest").textContent()).toBe("heaviest by points: 21 pt");
      });
    });

    describe("once a ticket in a tile is tapped, beside its key", () => {
      beforeEach(() => tile("next").locator('.ge-it[data-sel="CHK-5"]').click({ position: BESIDE_KEY }));

      test("opens that ticket's view", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-5`);
      });
    });
  });

  describe("in a factory with no sizes", () => {
    beforeEach(() => open({ graph: UNSIZED }));

    test("gives the critical path no points", async () => {
      expect(await tile("path").locator(".ge-pathpts").count()).toBe(0);
    });

    test("names no heaviest chain", async () => {
      expect(await tile("path").locator(".ge-heaviest").count()).toBe(0);
    });

    test("says nothing is held", async () => {
      expect(await tile("stuck").locator(".ge-none").textContent()).toBe("Nothing is held.");
    });
  });
});

describe("the line strip", () => {
  beforeEach(() => open());

  test("has a Hold bay, then a bay for each station", async () => {
    expect(await page.locator(".ge-bay").evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.bay ?? "Hold"))).toEqual(["Hold", "Build", "Review", "Merge"]);
  });

  test("puts the held tickets in the Hold bay", async () => {
    expect(await bay("Hold").locator(".ge-tok").allTextContents()).toEqual(["CHK-7", "CHK-8"]);
  });

  test("puts a ticket in its station's bay", async () => {
    expect(await bay("Review").locator(".ge-tok").allTextContents()).toEqual(["CHK-2"]);
  });

  test("colours a token by its ticket's state", async () => {
    expect(await classes(bay("Review").locator(".ge-tok"))).toContain("s-in-review");
  });

  test("marks a station that is a human gate", async () => {
    expect(await classes(bay("Review"))).toContain("gate");
  });

  test("leaves an ordinary station unmarked", async () => {
    expect(await classes(bay("Build"))).not.toContain("gate");
  });

  test("says when a bay is empty", async () => {
    expect(await bay("Merge").locator("small").textContent()).toBe("nothing here yet");
  });

  test("says how many tickets are still upstream", async () => {
    expect(await page.locator(".ge-linehead em").textContent()).toContain("3 still upstream");
  });

  describe("once a token is tapped, beside its key", () => {
    beforeEach(() => bay("Review").locator(".ge-tok").click({ position: BESIDE_KEY }));

    test("opens its ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });
  });
});

describe("the god's-eye view's width", () => {
  for (const [name, viewport] of [["an iPad upright", IPAD_UPRIGHT], ["an iPad on its side", IPAD_SIDE]] as const) {
    describe(`on ${name}`, () => {
      describe("the picture", () => {
        beforeEach(() => open({ viewport }));

        test("fits the page across", async () => {
          expect(await overflow()).toBeLessThanOrEqual(0);
        });
      });

      describe("a wave zoomed into", () => {
        beforeEach(async () => {
          await open({ viewport });
          await page.locator('.ge-wave[data-wave="2"]').click();
        });

        test("fits the page across", async () => {
          expect(await overflow()).toBeLessThanOrEqual(0);
        });
      });

      describe("a ticket's view", () => {
        beforeEach(async () => {
          await open({ viewport, hash: "#factory=Checkout%20v2&ticket=CHK-2", tool: "ticket" });
          await page.locator(".ge-ticket").waitFor();
        });

        test("fits the page across", async () => {
          expect(await overflow()).toBeLessThanOrEqual(0);
        });
      });
    });
  }

  describe("on a phone", () => {
    beforeEach(() => open({ viewport: PHONE }));

    test("fits the page across", async () => {
      expect(await overflow()).toBeLessThanOrEqual(0);
    });
  });
});

describe("a node's key", () => {
  beforeEach(() => open());

  test("is a link to the ticket", async () => {
    expect(await node("CHK-2").locator("a.ge-key").getAttribute("href")).toBe("https://tracker.test/browse/CHK-2");
  });

  test("opens in a new tab", async () => {
    expect(await node("CHK-2").locator("a.ge-key").getAttribute("target")).toBe("_blank");
  });
});

describe("a factory address that names a ticket", () => {
  describe("on a wide screen", () => {
    beforeEach(async () => {
      await open({ hash: `${CHECKOUT_HASH}&ticket=CHK-3` });
      await page.locator(".ge-ticket").waitFor();
    });

    test("opens the god's-eye view zoomed to that ticket", async () => {
      expect(await page.locator(".ge-ticket").locator("h3").textContent()).toBe("Ticket CHK-3");
    });

    test("ends the crumb at the ticket", async () => {
      expect(await crumb()).toEqual(["Factory", "Checkout v2", "CHK-3"]);
    });

    describe("then Back to the factory by the crumb", () => {
      beforeEach(async () => {
        await page.locator(".fcrumb .ge-up").click();
        await page.locator(".ge-plate").waitFor();
      });

      test("shows the picture with that ticket selected", async () => {
        expect(await nodesWith("selected")).toEqual(["CHK-3"]);
      });
    });
  });

  describe("on a wide screen, for a ticket the factory doesn't have", () => {
    beforeEach(() => open({ hash: `${CHECKOUT_HASH}&ticket=CHK-99` }));

    test("shows the picture", async () => {
      expect(await page.locator(".ge-plate").isVisible()).toBe(true);
    });

    test("selects nothing", async () => {
      expect(await nodesWith("selected")).toEqual([]);
    });
  });

  describe("on a phone", () => {
    beforeEach(() => open({ hash: `${CHECKOUT_HASH}&ticket=CHK-3`, viewport: PHONE }));

    test("highlights that ticket's card on the board", async () => {
      expect(await classes(page.locator('.fcard[data-key="CHK-3"]'))).toContain("target");
    });
  });
});
