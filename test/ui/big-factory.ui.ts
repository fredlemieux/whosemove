// A factory far bigger than a window, in both pictures: the picture fits the window and pans inside its frame, a
// navigator in the corner says where the frame is, and zooming in shows more rather than bigger. The factory is made
// up (../fixtures/big-factory.ts). Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Locator } from "playwright";
import { BIG_GRAPH, BIG_HASH } from "../fixtures/big-factory";
import { address, open, page, scale, sky, world } from "./gods-eye.harness";

const LAPTOP = { width: 1512, height: 860 };
const SHORT_WINDOW = { width: 1280, height: 600 };
const big = { graph: BIG_GRAPH, hash: BIG_HASH, viewport: LAPTOP } as const;

const stage = () => page.locator(".ge-stage");
const chartFrame = () => page.locator(".go-scroll");
const stageMap = () => page.locator(".ge-plate > .ge-map");
const chartMap = () => page.locator(".go-stage > .ge-map");
const pressed = (cards: "keys" | "titles") => page.locator(`[data-cards="${cards}"]`).getAttribute("aria-pressed");
/** How far the page itself still scrolls: the factory view is what scrolls, under the header. */
const pageScroll = () => page.locator("#factory-view").evaluate((el) => el.scrollHeight - el.clientHeight);
/** How far a frame's picture still pans, each way. */
const pans = (frame: Locator) => frame.evaluate((el) => ({ across: el.scrollWidth - el.clientWidth, down: el.scrollHeight - el.clientHeight }));
const panned = (frame: Locator) => frame.evaluate((el) => ({ left: Math.round(el.scrollLeft), top: Math.round(el.scrollTop) }));
/** The stage has been sized and the camera has stopped, so the picture is drawn where it will stay. */
async function settled() {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await world().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
}
/** Ctrl and the wheel, as a trackpad's pinch arrives, `steps` notches in at the frame's middle. */
async function zoomIn(frame: Locator, steps: number) {
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  for (let i = 0; i < steps; i++) await page.mouse.wheel(0, -60);
  await page.keyboard.up("Control");
  await settled();
}
/** How much of the navigator its box round the part in view covers, across. */
const framedShare = (map: Locator) =>
  map.evaluate((el) => Number(el.querySelector(".ge-map-view")!.getAttribute("width")) / el.querySelector("svg")!.viewBox.baseVal.width);
/** The names written on the chart, of one kind: a planet's key, its title, or the rest it says. */
const written = (line: "key" | "title" | "extra") =>
  page.locator(`.go-planet .go-${line}`).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height).filter((tall) => tall > 0));
const chartZoom = async () => Number(await sky().getAttribute("data-zoom"));

describe("A big factory in the god's-eye picture, on a laptop that remembers Titles", () => {
  beforeEach(async () => {
    await open({ ...big, cards: "titles" });
    await settled();
  });

  test("leaves the page nothing to scroll", async () => {
    expect(await pageScroll()).toBe(0);
  });

  test("shows the whole factory, with nothing to pan", async () => {
    expect(await pans(stage())).toEqual({ across: 0, down: 0 });
  });

  test("opens on Keys, as a title couldn't be read with this much in view", async () => {
    expect(await pressed("keys")).toBe("true");
  });

  test("still remembers Titles for a factory that has room for them", async () => {
    expect(await page.evaluate(() => localStorage.getItem("whosemove.cards"))).toBe("titles");
  });

  test("draws each card with its number alone", async () => {
    expect(await world().getAttribute("data-detail")).toBe("far");
  });

  test("keeps the navigator away while everything is in view", async () => {
    expect(await stageMap().isVisible()).toBe(false);
  });

  test("draws no scrollbar on its stage", async () => {
    expect(await stage().evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe("none");
  });

  describe("zoomed in with ctrl and the wheel", () => {
    beforeEach(() => zoomIn(stage(), 3));

    test("pans inside its stage", async () => {
      expect((await pans(stage())).across).toBeGreaterThan(0);
    });

    test("still leaves the page nothing to scroll", async () => {
      expect(await pageScroll()).toBe(0);
    });

    test("shows the navigator", async () => {
      expect(await stageMap().isVisible()).toBe(true);
    });

    test("boxes only the part in view on the navigator", async () => {
      expect(await framedShare(stageMap())).toBeLessThan(0.6);
    });

    describe("then a click on the navigator's far corner", () => {
      beforeEach(async () => {
        const box = (await stageMap().boundingBox())!;
        await stageMap().click({ position: { x: box.width - 9, y: box.height - 9 } });
      });

      test("pans across to the picture's end", async () => {
        expect((await panned(stage())).left).toBe((await pans(stage())).across);
      });

      test("pans down to the picture's foot", async () => {
        expect((await panned(stage())).top).toBe((await pans(stage())).down);
      });

      test("opens no ticket", async () => {
        expect(await address()).toBe(BIG_HASH);
      });
    });

    describe("then the navigator's box dragged to the left", () => {
      let before: { left: number; top: number };

      beforeEach(async () => {
        before = await panned(stage());
        const box = (await stageMap().boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 4, box.y + box.height / 2, { steps: 4 });
        await page.mouse.up();
      });

      test("pans the picture back toward its start", async () => {
        expect((await panned(stage())).left).toBeLessThan(before.left);
      });
    });

    describe("then the picture dragged with a mouse", () => {
      let before: { left: number; top: number };

      beforeEach(async () => {
        before = await panned(stage());
        const box = (await stage().boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2 - 40, { steps: 6 });
        await page.mouse.up();
      });

      test("pans across by as far as the mouse went", async () => {
        expect((await panned(stage())).left).toBe(before.left + 120);
      });

      test("pans down by as far as the mouse went", async () => {
        expect((await panned(stage())).top).toBe(before.top + 40);
      });

      test("opens no ticket, whatever card the drag began on", async () => {
        expect(await address()).toBe(BIG_HASH);
      });
    });
  });

  describe("once Titles is asked for", () => {
    beforeEach(async () => {
      await page.locator('[data-cards="titles"]').click();
      await settled();
    });

    test("shows Titles", async () => {
      expect(await pressed("titles")).toBe("true");
    });

    test("zooms in to where a title can be read", async () => {
      expect(await scale()).toBe(0.7);
    });

    test("shows the navigator", async () => {
      expect(await stageMap().isVisible()).toBe(true);
    });

    test("still leaves the page nothing to scroll", async () => {
      expect(await pageScroll()).toBe(0);
    });
  });
});

describe("A big factory in the god's-eye picture, in a window too short for a stage worth having", () => {
  beforeEach(async () => {
    await open({ ...big, viewport: SHORT_WINDOW });
    await settled();
  });

  test("gives the stage the height the whole factory takes", async () => {
    expect((await pans(stage())).down).toBe(0);
  });

  test("gives the stage no more than a windowful", async () => {
    const view = (await page.locator("#factory-view").boundingBox())!;
    expect((await stage().boundingBox())!.height).toBeLessThan(view.height);
  });

  test("lets the page scroll down to it", async () => {
    expect(await pageScroll()).toBeGreaterThan(0);
  });
});

describe("A big factory on the orbit chart, on a laptop set to Keys", () => {
  beforeEach(async () => {
    await open({ ...big, picture: "orbit", cards: "keys" });
    await sky().waitFor();
    await settled();
  });

  test("leaves the page nothing to scroll", async () => {
    expect(await pageScroll()).toBe(0);
  });

  test("shows the whole chart", async () => {
    expect(await chartZoom()).toBe(1);
  });

  test("keeps the navigator away while everything is in view", async () => {
    expect(await chartMap().isVisible()).toBe(false);
  });

  test("writes a key only where it has room", async () => {
    expect((await written("key")).length).toBeLessThan(BIG_GRAPH.tickets.length);
  });

  test("writes the keys of some planets all the same", async () => {
    expect((await written("key")).length).toBeGreaterThan(0);
  });

  describe("once a ticket whose key had no room is searched for", () => {
    let unnamed: string;
    const keyTall = (key: string) => page.locator(`.go-planet[data-key="${key}"] .go-key`).evaluate((el) => el.getBoundingClientRect().height);

    beforeEach(async () => {
      unnamed = (await page.locator('.go-planet:has(.go-label[data-lines="0"])').first().getAttribute("data-key"))!;
      await page.locator("#ge-q").fill(unnamed);
    });

    test("writes that planet's key", async () => {
      expect(await keyTall(unnamed)).toBeGreaterThan(0);
    });
  });

  test("writes no titles", async () => {
    expect(await written("title")).toEqual([]);
  });

  describe("zoomed in with ctrl and the wheel", () => {
    let keyTall: number;

    beforeEach(async () => {
      keyTall = (await written("key"))[0]!;
      await zoomIn(chartFrame(), 4);
    });

    test("makes the chart bigger in its frame", async () => {
      expect(await chartZoom()).toBeCloseTo(Math.exp(1.2), 2);
    });

    test("still leaves the page nothing to scroll", async () => {
      expect(await pageScroll()).toBe(0);
    });

    test("shows the navigator", async () => {
      expect(await chartMap().isVisible()).toBe(true);
    });

    test("draws no scrollbar on its frame", async () => {
      expect(await chartFrame().evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe("none");
    });

    test("keeps a key the size it was on screen", async () => {
      expect((await written("key"))[0]!).toBeCloseTo(keyTall, 0);
    });

    test("writes titles, Keys or not", async () => {
      expect((await written("title")).length).toBeGreaterThan(0);
    });

    test("writes a title only where it has room", async () => {
      expect((await written("title")).length).toBeLessThan(BIG_GRAPH.tickets.length);
    });

    test("doesn't yet say more than a title", async () => {
      expect(await written("extra")).toEqual([]);
    });

    describe("and in again", () => {
      beforeEach(() => zoomIn(chartFrame(), 2));

      test("goes past three times as close, in a frame this small", async () => {
        expect(await chartZoom()).toBeGreaterThan(3);
      });

      test("says where a ticket is on the line, and how big it is", async () => {
        expect((await written("extra")).length).toBeGreaterThan(0);
      });

      test("keeps a key the size it was on screen", async () => {
        expect((await written("key"))[0]!).toBeCloseTo(keyTall, 0);
      });
    });

    describe("then a click on the navigator's foot", () => {
      beforeEach(async () => {
        const box = (await chartMap().boundingBox())!;
        await chartMap().click({ position: { x: box.width / 2, y: box.height - 9 } });
      });

      test("pans down to the chart's foot", async () => {
        expect((await panned(chartFrame())).top).toBe((await pans(chartFrame())).down);
      });
    });
  });
});
