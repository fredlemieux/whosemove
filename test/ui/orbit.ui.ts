// The orbit chart in a real browser: its toggle and what it draws. Its hovers, taps, drift and live updates are in
// orbit-moves.ui.ts. Run with `bun run test:ui` (needs `bunx playwright install chromium` once).
import { beforeEach, describe, expect, test } from "bun:test";
import { classes, DESKTOP, IPAD_SIDE, IPAD_UPRIGHT, node, open, overflow, page, PHONE, planet, served, sky, token, UNSIZED, update } from "./gods-eye.harness";

const shows = (selector: string) => page.locator(selector).isVisible();
const count = (selector: string) => page.locator(selector).count();
const texts = (selector: string) => page.locator(selector).allTextContents();
const pressed = (picture: "gods-eye" | "orbit") => page.locator(`[data-picture="${picture}"]`).getAttribute("aria-pressed");
const remembered = () => page.evaluate(() => localStorage.getItem("whosemove.picture"));
const pick = (picture: "gods-eye" | "orbit") => page.locator(`[data-picture="${picture}"]`).click();
/** Where a planet or a comet is on the chart, in the chart's own units from the sun. */
const at = async (key: string) => (await planet(key).getAttribute("transform"))!.match(/-?\d+(\.\d+)?/g)!.map(Number) as [number, number];
const fromSun = async (key: string) => Math.hypot(...(await at(key)));
const radius = async (key: string) => Number(await planet(key).locator(".go-body").getAttribute("r"));
const paint = (key: string, part: string, property: "stroke" | "fill") =>
  planet(key).locator(part).evaluate((el, p) => getComputedStyle(el)[p as "stroke" | "fill"], property);
/** A point along the gold spiral, in the chart's units: 0 is its start and 1 its end. */
const alongSpiral = (share: number) =>
  page.locator(".go-sky > .go-spiral").evaluate((el, t) => {
    const path = el as SVGPathElement;
    const p = path.getPointAtLength(path.getTotalLength() * t);
    return [p.x, p.y] as [number, number];
  }, share);
const apart = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe("the God's-eye | Orbit toggle", () => {
  describe("when the config hasn't turned Orbit on", () => {
    beforeEach(() => open({ viewport: DESKTOP, orbit: false }));

    test("isn't there", async () => {
      expect(await page.locator(".ge-pictures").isVisible()).toBe(false);
    });
  });

  describe("when the config hasn't turned Orbit on, on a device that remembered Orbit", () => {
    beforeEach(() => open({ viewport: DESKTOP, orbit: false, picture: "orbit" }));

    test("shows the god's-eye picture", async () => {
      expect(await page.locator(".ge-stage").isVisible()).toBe(true);
    });

    test("leaves the orbit chart off the page", async () => {
      expect(await sky().isVisible()).toBe(false);
    });

    test("still remembers Orbit for when it's turned on", async () => {
      expect(await remembered()).toBe("orbit");
    });
  });

  describe("on a device that has never used it", () => {
    beforeEach(() => open({ viewport: DESKTOP }));

    test("sits beside Keys | Titles", async () => {
      expect(await page.locator(".ge-switch:has([data-cards]) + .ge-pictures").isVisible()).toBe(true);
    });

    test("starts on God's-eye", async () => {
      expect(await pressed("gods-eye")).toBe("true");
    });

    test("leaves Orbit unpressed", async () => {
      expect(await pressed("orbit")).toBe("false");
    });

    test("shows the god's-eye picture", async () => {
      expect(await shows(".ge-stage")).toBe(true);
    });

    test("keeps the orbit chart off the page", async () => {
      expect(await shows(".go-stage")).toBe(false);
    });
  });

  describe("once Orbit is picked", () => {
    beforeEach(async () => {
      await open({ viewport: DESKTOP });
      await pick("orbit");
    });

    test("shows the orbit chart", async () => {
      expect(await shows(".go-sky")).toBe(true);
    });

    test("takes the god's-eye picture away", async () => {
      expect(await shows(".ge-stage")).toBe(false);
    });

    test("marks Orbit as pressed", async () => {
      expect(await pressed("orbit")).toBe("true");
    });

    test("remembers Orbit on this device", async () => {
      expect(await remembered()).toBe("orbit");
    });

    test("keeps the four tiles", async () => {
      expect(await count(".ge-tile")).toBe(4);
    });

    test("keeps the line of station bays", async () => {
      expect(await texts(".ge-bay .ge-bayname")).toHaveLength(4);
    });

    test("keeps the search", async () => {
      expect(await shows("#ge-q")).toBe(true);
    });

    describe("and the page is loaded again", () => {
      beforeEach(async () => {
        await page.reload();
        await sky().waitFor();
      });

      test("opens on the orbit chart", async () => {
        expect(await pressed("orbit")).toBe("true");
      });
    });

    describe("and God's-eye is picked again", () => {
      beforeEach(() => pick("gods-eye"));

      test("shows the god's-eye picture", async () => {
        expect(await node("CHK-2").isVisible()).toBe(true);
      });

      test("takes the orbit chart away", async () => {
        expect(await shows(".go-stage")).toBe(false);
      });

      test("remembers God's-eye on this device", async () => {
        expect(await remembered()).toBe("gods-eye");
      });
    });
  });

  describe("on a device that remembered Orbit", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("opens on the orbit chart", async () => {
      expect(await shows(".go-sky")).toBe(true);
    });

    test("doesn't draw the god's-eye cards", async () => {
      expect(await count(".ge-node")).toBe(0);
    });
  });

  describe("on a phone that remembered Orbit", () => {
    beforeEach(async () => {
      await open({ viewport: DESKTOP, picture: "orbit" });
      await page.setViewportSize(PHONE);
      await page.locator(".waves").waitFor();
    });

    test("isn't offered", async () => {
      expect(await count("[data-picture]")).toBe(0);
    });

    test("leaves the phone its wave board", async () => {
      expect(await count(".go-sky")).toBe(0);
    });
  });
});

describe("the orbit chart", () => {
  describe("of a factory", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("has a planet for every ticket of the factory", async () => {
      expect(await count(".go-sky .go-planet:not(.go-comet)")).toBe(10);
    });

    test("has a ring for every wave", async () => {
      expect(await count(".go-ring")).toBe(4);
    });

    test("numbers its rings from the outside in", async () => {
      expect(await texts(".go-wave text")).toEqual(["I", "II", "III", "IV"]);
    });

    test("names a sector for every group", async () => {
      expect((await texts(".go-name")).map((t) => t.replace(/\d.*/, ""))).toEqual(["Payments", "Receipts"]);
    });

    test("says how many tickets a sector holds", async () => {
      expect((await texts(".go-name"))[0]).toContain("4 tickets");
    });

    test("puts the sun at its centre", async () => {
      const [sun, chart] = await Promise.all([page.locator(".go-sun circle").boundingBox(), sky().boundingBox()]);
      expect(Math.round(sun!.x + sun!.width / 2)).toBe(Math.round(chart!.x + chart!.width / 2));
    });

    test("counts what has shipped on the sun", async () => {
      expect(await page.locator(".go-shipped").textContent()).toBe("1/10");
    });

    test("puts wave 1 on the outermost ring", async () => {
      expect(await fromSun("CHK-1")).toBeGreaterThan(await fromSun("CHK-2"));
    });

    test("brings each later wave closer to the sun", async () => {
      const far = await Promise.all(["CHK-2", "CHK-3", "CHK-4"].map(fromSun));
      expect(far).toEqual([...far].sort((a, b) => b - a));
    });

    test("fits the window without scrolling sideways", async () => {
      expect(await overflow()).toBeLessThanOrEqual(0);
    });

    test("explains itself in a key", async () => {
      expect(await count(".go-legend li")).toBeGreaterThan(4);
    });

    test("labels a planet with its key", async () => {
      expect(await planet("CHK-5").locator(".go-key").textContent()).toBe("CHK-5");
    });
  });

  describe("a planet's size", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("is bigger for more points", async () => {
      expect(await radius("CHK-6")).toBeGreaterThan(await radius("CHK-5"));
    });

    test("is smallest for a ticket with no points", async () => {
      expect(await radius("CHK-10")).toBeLessThanOrEqual(await radius("CHK-7"));
    });

    test("is still big enough to see with no points", async () => {
      expect((await planet("CHK-10").locator(".go-body").boundingBox())!.width).toBeGreaterThan(8);
    });
  });

  describe("a planet's colour", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("is the review colour for a ticket in review", async () => {
      expect(await paint("CHK-2", ".go-body", "stroke")).toBe(await token("--st-review"));
    });

    test("is the ready colour for a ticket ready to start", async () => {
      expect(await paint("CHK-5", ".go-body", "stroke")).toBe(await token("--st-ready"));
    });

    test("is the blocked colour for a ticket still waiting", async () => {
      expect(await paint("CHK-3", ".go-body", "stroke")).toBe(await token("--st-blocked"));
    });

    test("is the needs-you colour for a ticket waiting on me", async () => {
      expect(await paint("CHK-9", ".go-body", "stroke")).toBe(await token("--st-needs"));
    });

    test("is the held colour for a ticket on hold", async () => {
      expect(await paint("CHK-7", ".go-body", "stroke")).toBe(await token("--st-held"));
    });

    test("is the done state's for a finished ticket", async () => {
      expect(await classes(planet("CHK-1"))).toContain("s-done");
    });

    test("fades a finished ticket's name, as settled", async () => {
      expect(await paint("CHK-1", ".go-key", "fill")).toBe(await token("--ink-3"));
    });

    test("rings a ticket that is at a station", async () => {
      expect(await planet("CHK-2").locator(".go-station").count()).toBe(1);
    });

    test("leaves a ticket that isn't on the line unringed", async () => {
      expect(await planet("CHK-5").locator(".go-station").count()).toBe(0);
    });
  });

  describe("a building ticket", () => {
    beforeEach(async () => {
      await open({ viewport: DESKTOP, picture: "orbit" });
      await update(() => {
        served("CHK-5").state = "building";
      });
    });

    test("is the building colour", async () => {
      expect(await paint("CHK-5", ".go-body", "stroke")).toBe(await token("--st-building"));
    });
  });

  describe("the critical path", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("is a line in the critical colour", async () => {
      expect(await page.locator(".go-sky > .go-spiral").evaluate((el) => getComputedStyle(el).stroke)).toBe(await token("--st-critical"));
    });

    test("starts at its first planet", async () => {
      expect(apart(await alongSpiral(0), await at("CHK-2"))).toBeLessThan(1);
    });

    test("ends on the sun", async () => {
      expect(Math.hypot(...(await alongSpiral(1)))).toBeLessThan(40);
    });

    test("haloes the planets on it", async () => {
      expect(await page.locator(".go-sky .go-planet.critical").evaluateAll((els) => els.map((e) => (e as SVGElement).dataset.key).sort())).toEqual(["CHK-2", "CHK-3", "CHK-4"]);
    });

    test("turns the same way at every planet, as a spiral does", async () => {
      const angles = (await Promise.all(["CHK-2", "CHK-3", "CHK-4"].map(at))).map(([x, y]) => (Math.atan2(y, x) * 180) / Math.PI);
      expect(angles).toEqual([...angles].sort((a, b) => a - b));
    });

    test("dots the heaviest chain when it's a different one", async () => {
      expect(await classes(planet("CHK-6"))).toContain("heavy");
    });
  });

  describe("a held ticket", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("is eclipsed by a shadow disc", async () => {
      expect(await planet("CHK-7").locator(".go-shadow").count()).toBe(1);
    });

    test("is eclipsed when an outside blocker holds it", async () => {
      expect(await planet("CHK-8").locator(".go-shadow").count()).toBe(1);
    });

    test("has its shadow over the planet, not beside it", async () => {
      const [body, shadow] = await Promise.all([planet("CHK-7").locator(".go-body").boundingBox(), planet("CHK-7").locator(".go-shadow").boundingBox()]);
      expect(shadow!.x).toBeLessThan(body!.x + body!.width);
    });

    test("leaves a ticket nobody holds in the light", async () => {
      expect(await planet("CHK-5").locator(".go-shadow").count()).toBe(0);
    });
  });

  describe("an outside blocker", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit" }));

    test("is a comet", async () => {
      expect(await classes(planet("PAY-1"))).toContain("go-comet");
    });

    test("flies outside the outermost ring", async () => {
      expect(await fromSun("PAY-1")).toBeGreaterThan(await fromSun("CHK-8"));
    });

    test("has a tail", async () => {
      expect(await planet("PAY-1").locator(".go-tail path").count()).toBe(1);
    });

    test("points its tail at the ticket it holds up", async () => {
      const [comet, held] = await Promise.all([at("PAY-1"), at("CHK-8")]);
      const bearing = (Math.atan2(held[1] - comet[1], held[0] - comet[0]) * 180) / Math.PI;
      const turned = Number((await planet("PAY-1").locator(".go-tail").getAttribute("transform"))!.match(/-?\d+(\.\d+)?/)![0]);
      expect(turned).toBeCloseTo(bearing, 1);
    });

    test("is in the held colour while it's open", async () => {
      expect(await paint("PAY-1", ".go-body", "stroke")).toBe(await token("--st-held"));
    });

    test("is joined to the ticket it holds up", async () => {
      expect(await count('.go-edge.holding[data-from="PAY-1"][data-to="CHK-8"]')).toBe(1);
    });
  });

  describe("with Titles on", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit", cards: "titles" }));

    test("writes a ticket's title under its key", async () => {
      expect(await planet("CHK-10").locator(".go-title").isVisible()).toBe(true);
    });

    test("cuts a long title short", async () => {
      expect(await planet("CHK-2").locator(".go-title").textContent()).toBe("Payment form posts to…");
    });

    describe("then Keys", () => {
      beforeEach(() => page.locator('[data-cards="keys"]').click());

      test("takes the titles away", async () => {
        expect(await planet("CHK-10").locator(".go-title").isVisible()).toBe(false);
      });

      test("keeps the keys", async () => {
        expect(await planet("CHK-10").locator(".go-key").isVisible()).toBe(true);
      });
    });
  });

  describe("of a factory with no points", () => {
    beforeEach(() => open({ viewport: DESKTOP, picture: "orbit", graph: UNSIZED }));

    test("draws every planet the same size", async () => {
      expect(await radius("CHK-1")).toBe(await radius("CHK-3"));
    });

    test("doesn't say a planet is as big as its points", async () => {
      expect(await page.locator(".go-caption").textContent()).not.toContain("points");
    });
  });

  describe("on an iPad on its side", () => {
    beforeEach(() => open({ viewport: IPAD_SIDE, picture: "orbit" }));

    test("fits the window without scrolling sideways", async () => {
      expect(await overflow()).toBeLessThanOrEqual(0);
    });

    test("is a circle, as wide as it is tall", async () => {
      const ring = (await page.locator(".go-ring.outer").boundingBox())!;
      expect(Math.round(ring.width)).toBe(Math.round(ring.height));
    });

    test("puts its key in the margin beside the chart", async () => {
      const [key, limb] = await Promise.all([page.locator(".go-legend").boundingBox(), page.locator(".go-limb").last().boundingBox()]);
      expect(key!.x).toBeGreaterThan(limb!.x + limb!.width);
    });
  });

  describe("on an iPad upright", () => {
    beforeEach(() => open({ viewport: IPAD_UPRIGHT, picture: "orbit" }));

    test("fits the window without scrolling sideways", async () => {
      expect(await overflow()).toBeLessThanOrEqual(0);
    });

    test("keeps the whole chart inside the plate", async () => {
      const [limb, plate] = await Promise.all([page.locator(".go-limb").last().boundingBox(), page.locator(".ge-plate").boundingBox()]);
      expect(limb!.x).toBeGreaterThanOrEqual(plate!.x);
    });

    test("puts its key under the chart, where there's room", async () => {
      const [key, limb] = await Promise.all([page.locator(".go-legend").boundingBox(), page.locator(".go-limb").last().boundingBox()]);
      expect(key!.y).toBeGreaterThan(limb!.y + limb!.height - 1);
    });
  });
});
