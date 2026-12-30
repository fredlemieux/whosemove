// The god's-eye picture uses the stage's whole width: where the window's height, not its width, is what limits the
// zoom, the waves move apart to fill the stage and the cards stay the size the height allows. The factories are made
// up (../fixtures). Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Locator } from "playwright";
import { buildFeature } from "../../src/features";
import { CARD_SIZE, insideAt, layout } from "../../web/factory-layout.js";
import { BIG_GRAPH, BIG_HASH } from "../fixtures/big-factory";
import { DEEP_GRAPH, DEEP_HASH } from "../fixtures/deep-factory";
import { edge, node, open, page, scale, update, world } from "./gods-eye.harness";

const LAPTOP = { width: 1512, height: 860 };
const WIDE_SCREEN = { width: 1920, height: 1080 };
const NARROW = { width: 900, height: 900 };
const deep = { graph: DEEP_GRAPH, hash: DEEP_HASH, viewport: LAPTOP } as const;
const FIRST = DEEP_GRAPH.tickets[0]!.key;
const LAST = DEEP_GRAPH.tickets.at(-1)!.key;
const LINK = DEEP_GRAPH.links[0]!;
/** The deep factory's picture with its waves at their own spacing. */
const OWN = layout(buildFeature(DEEP_GRAPH, [], []));

const stage = () => page.locator(".ge-stage");
const sizer = () => page.locator(".ge-sizer");
const stageMap = () => page.locator(".ge-plate > .ge-map");
/** The room the stage has for its picture. */
const room = () => stage().evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight }));
/** How big the whole picture is on screen. */
const drawn = async () => {
  const box = (await sizer().boundingBox())!;
  return { width: box.width, height: box.height };
};
/** How far the picture is from each side of its stage. */
const margins = async () => {
  const [frame, picture] = [(await stage().boundingBox())!, (await sizer().boundingBox())!];
  return { left: picture.x - frame.x, right: frame.x + frame.width - (picture.x + picture.width) };
};
/** How far the stage's width is from the picture's. */
const widthToSpare = async () => (await room()).width - (await drawn()).width;
/** How far wave 2 is from wave 1, in the picture's own units. */
const waveGap = () =>
  world().evaluate((el) => {
    const left = (wave: number) => parseFloat(el.querySelector<HTMLElement>(`.ge-wave[data-wave="${wave}"]`)!.style.left);
    return left(2) - left(1);
  });
/** How far the picture still pans across. */
const pansAcross = () => stage().evaluate((el) => el.scrollWidth - el.clientWidth);
/** The stage has been sized and the camera has stopped, so the picture is drawn where it will stay. */
async function settled() {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await world().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
}
/** Ctrl and the wheel, as a trackpad's pinch arrives, `steps` notches at the stage's middle: in, or back out. */
async function zoom(steps: number, way: "in" | "out") {
  const box = (await stage().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  for (let i = 0; i < steps; i++) await page.mouse.wheel(0, way === "in" ? -60 : 60);
  await page.keyboard.up("Control");
  await settled();
}
/** The navigator's picture, its box round the part in view, and how big each is in the picture's units. */
const onMap = (map: Locator) =>
  map.evaluate((el) => {
    const whole = el.querySelector("svg")!.viewBox.baseVal;
    const box = el.querySelector(".ge-map-view")!;
    return { width: whole.width, height: whole.height, inView: { width: Number(box.getAttribute("width")), height: Number(box.getAttribute("height")) } };
  });

describe("A factory too deep for a laptop's window, in the god's-eye picture", () => {
  beforeEach(async () => {
    await open(deep);
    await settled();
  });

  test("is as wide as its stage", async () => {
    expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
  });

  test("is as tall as its stage", async () => {
    expect(Math.abs((await room()).height - (await drawn()).height)).toBeLessThanOrEqual(1);
  });

  test("has nothing to pan across", async () => {
    expect(await pansAcross()).toBe(0);
  });

  test("keeps the navigator away while everything is in view", async () => {
    expect(await stageMap().isVisible()).toBe(false);
  });

  test("moves its waves further apart than their own spacing", async () => {
    expect(await waveGap()).toBeGreaterThan(CARD_SIZE.column);
  });

  test("puts its first wave by the stage's left side", async () => {
    expect((await node(FIRST).boundingBox())!.x - (await stage().boundingBox())!.x).toBeLessThan(16);
  });

  test("puts its last wave by the stage's right side", async () => {
    const [frame, card] = [(await stage().boundingBox())!, (await node(LAST).boundingBox())!];
    expect(frame.x + frame.width - (card.x + card.width)).toBeLessThan(20);
  });

  test("is zoomed no further in than the stage's height allows", async () => {
    expect((await scale()) * OWN.height).toBeLessThanOrEqual((await room()).height + 1);
  });

  test("draws a card no wider than that zoom makes it", async () => {
    expect((await node(FIRST).boundingBox())!.width).toBeCloseTo(CARD_SIZE.width * (await scale()), 0);
  });

  test("draws a card no taller than that zoom makes it", async () => {
    expect((await node(FIRST).boundingBox())!.height).toBeCloseTo(CARD_SIZE.height * (await scale()), 0);
  });

  test("writes a card's text at the size that zoom gives", async () => {
    expect(Number(await world().evaluate((el) => el.style.getPropertyValue("--inside")))).toBeCloseTo(insideAt(await scale()), 2);
  });

  test("starts a link at its blocker's right edge", async () => {
    const [line, card] = [(await edge(LINK.blocker, LINK.blocked).boundingBox())!, (await node(LINK.blocker).boundingBox())!];
    expect(Math.abs(line.x - (card.x + card.width))).toBeLessThan(1.5);
  });

  test("ends a link at its blocked ticket's left edge", async () => {
    const [line, card] = [(await edge(LINK.blocker, LINK.blocked).boundingBox())!, (await node(LINK.blocked).boundingBox())!];
    expect(Math.abs(line.x + line.width - card.x)).toBeLessThan(1.5);
  });

  describe("zoomed in with ctrl and the wheel", () => {
    let before: { scale: number; gap: number };

    beforeEach(async () => {
      before = { scale: await scale(), gap: await waveGap() };
      await zoom(3, "in");
    });

    test("zooms in", async () => {
      expect(await scale()).toBeGreaterThan(before.scale);
    });

    test("leaves its waves as far apart in the picture", async () => {
      expect(await waveGap()).toBe(before.gap);
    });

    test("pans across", async () => {
      expect(await pansAcross()).toBeGreaterThan(0);
    });

    test("shows the navigator", async () => {
      expect(await stageMap().isVisible()).toBe(true);
    });

    test("draws the navigator in the spread picture's shape", async () => {
      const [map, picture] = [await onMap(stageMap()), await drawn()];
      expect(map.width / map.height).toBeCloseTo(picture.width / picture.height, 1);
    });

    test("boxes on the navigator the share of the picture across that is in view", async () => {
      const map = await onMap(stageMap());
      expect(map.inView.width / map.width).toBeCloseTo((await room()).width / (await drawn()).width, 2);
    });

    test("boxes on the navigator the share of the picture down that is in view", async () => {
      const map = await onMap(stageMap());
      expect(map.inView.height / map.height).toBeCloseTo((await room()).height / (await drawn()).height, 2);
    });

    describe("then the line under it folded", () => {
      let on: { zoom: number; share: number };
      /** How far across the picture the stage's middle is. */
      const middle = async () => {
        const [frame, picture] = [(await stage().boundingBox())!, (await sizer().boundingBox())!];
        return (frame.x + frame.width / 2 - picture.x) / picture.width;
      };

      beforeEach(async () => {
        on = { zoom: await scale(), share: await middle() };
        await page.locator(".ge-linehead").click();
        await settled();
      });

      test("keeps the zoom the reader chose", async () => {
        expect(await scale()).toBe(on.zoom);
      });

      test("keeps the stage's middle on the same part of the picture", async () => {
        expect(await middle()).toBeCloseTo(on.share, 2);
      });
    });

    describe("then zoomed back out as far as it goes", () => {
      beforeEach(() => zoom(8, "out"));

      test("comes back to the zoom it opened at", async () => {
        expect(await scale()).toBe(before.scale);
      });

      test("is as wide as its stage again", async () => {
        expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
      });
    });
  });

  describe("once the line under it is folded", () => {
    let before: { scale: number; gap: number };

    beforeEach(async () => {
      before = { scale: await scale(), gap: await waveGap() };
      await page.locator(".ge-linehead").click();
      await settled();
    });

    test("grows into the taller stage", async () => {
      expect(await scale()).toBeGreaterThan(before.scale);
    });

    test("is still as wide as its stage", async () => {
      expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
    });

    test("moves its waves closer, as its bigger cards leave less width to fill", async () => {
      expect(await waveGap()).toBeLessThan(before.gap);
    });
  });

  describe("after a live update to one of its tickets", () => {
    let before: number;

    beforeEach(async () => {
      before = await waveGap();
      await update((s) => {
        s.features[0]!.cards[0]!.title = "Geology: the borehole survey, again";
      });
      await settled();
    });

    test("keeps its waves as far apart", async () => {
      expect(await waveGap()).toBe(before);
    });

    test("is still as wide as its stage", async () => {
      expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
    });
  });

  describe("once the window is made too narrow for it", () => {
    beforeEach(async () => {
      await page.setViewportSize(NARROW);
      await settled();
    });

    test("puts its waves back at their own spacing", async () => {
      expect(await waveGap()).toBe(CARD_SIZE.column);
    });

    test("pans across", async () => {
      expect(await pansAcross()).toBeGreaterThan(0);
    });
  });

  describe("in the dark theme", () => {
    beforeEach(async () => {
      await page.emulateMedia({ colorScheme: "dark" });
      await settled();
    });

    test("is as wide as its stage", async () => {
      expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
    });
  });
});

describe("A factory too deep for a wide screen's window, in the god's-eye picture", () => {
  beforeEach(async () => {
    await open({ ...deep, viewport: WIDE_SCREEN, cards: "keys" });
    await settled();
  });

  test("is as wide as its stage", async () => {
    expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
  });

  test("is zoomed no further in than the stage's height allows", async () => {
    expect((await scale()) * OWN.height).toBeLessThanOrEqual((await room()).height + 1);
  });
});

describe("A deep factory in a window narrower than its picture", () => {
  beforeEach(async () => {
    await open({ ...deep, viewport: NARROW });
    await settled();
  });

  test("keeps its waves at their own spacing", async () => {
    expect(await waveGap()).toBe(CARD_SIZE.column);
  });

  test("is as wide as it always was at this zoom", async () => {
    expect((await drawn()).width).toBe(Math.ceil(OWN.width * (await scale())));
  });

  test("shows the navigator, as the picture is wider than the stage", async () => {
    expect(await stageMap().isVisible()).toBe(true);
  });

  describe("once the window is made wide", () => {
    beforeEach(async () => {
      await page.setViewportSize(LAPTOP);
      await settled();
    });

    test("spreads its waves to the stage's width", async () => {
      expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
    });
  });
});

describe("A long factory that a window's width limits, not its height", () => {
  beforeEach(async () => {
    await open({ graph: BIG_GRAPH, hash: BIG_HASH, viewport: WIDE_SCREEN });
    await settled();
  });

  test("keeps its waves at their own spacing", async () => {
    expect(await waveGap()).toBe(CARD_SIZE.column);
  });

  test("is as wide as its stage, as it always was", async () => {
    expect(Math.abs(await widthToSpare())).toBeLessThanOrEqual(1);
  });
});

describe("A small factory in a window far wider than it needs", () => {
  beforeEach(async () => {
    await open({ viewport: WIDE_SCREEN });
    await settled();
  });

  test("moves its waves no further apart than twice their own spacing", async () => {
    expect(await waveGap()).toBe(CARD_SIZE.column * 2);
  });

  test("stays in the middle of its stage", async () => {
    const { left, right } = await margins();
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  });
});
