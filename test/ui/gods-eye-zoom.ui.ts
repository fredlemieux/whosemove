// The god's-eye picture's zoom in a real browser: a pinch, a trackpad's pinch and a double tap zoom the picture
// rather than the page, and what a card shows comes from how far in it is. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import fixture from "../fixtures/forty-tickets.json";
import type { FeatureGraph } from "../../src/types";
import { IPAD_SIDE, IPAD_UPRIGHT, node, open as openFactory, page, scale, update, world } from "./gods-eye.harness";

const FORTY = { ...(fixture.graph as FeatureGraph), name: "Checkout v2" };
const stage = () => page.locator(".ge-stage");
const detail = () => world().getAttribute("data-detail");
const pageZoom = () => page.evaluate(() => visualViewport!.scale);
/** Waits for the picture's opening ease to finish: until then a card isn't where it's going. */
const settled = () => world().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));
/** Opens the factory, and waits until its picture is fitted to the stage and still. */
async function open(o: Parameters<typeof openFactory>[0]) {
  await openFactory(o);
  await world().and(page.locator("[data-scale]")).waitFor({ state: "attached" }); // fitted: the camera has set its zoom
  await settled();
}
const middle = async (key: string) => {
  await settled();
  const b = (await node(key).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Two fingers on `at`, `from` pixels apart, moved until they're `to` apart: a pinch, exactly. */
async function pinch(at: { x: number; y: number }, from: number, to: number) {
  const cdp = await page.context().newCDPSession(page);
  const fingers = (apart: number) => [{ x: at.x - apart / 2, y: at.y, id: 1 }, { x: at.x + apart / 2, y: at.y, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(from) });
  for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(from + ((to - from) * i) / 8) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** Two quick taps on the picture's background, away from every card and heading. */
async function doubleTapBackground() {
  const b = (await stage().boundingBox())!;
  const at = { x: b.x + 6, y: b.y + b.height - 6 };
  await page.touchscreen.tap(at.x, at.y);
  await page.touchscreen.tap(at.x, at.y);
}

describe("A pinch on the picture, on an upright iPad", () => {
  let start: number;

  beforeEach(async () => {
    await open({ viewport: IPAD_UPRIGHT, touch: true });
    start = await scale();
  });

  describe("fingers spread to twice as far apart", () => {
    let before: { x: number; y: number };

    beforeEach(async () => {
      before = await middle("CHK-2");
      await pinch(before, 100, 200);
    });

    test("zooms the picture in twice as far", async () => {
      expect(await scale()).toBeCloseTo(start * 2, 2);
    });

    test("leaves the page itself as it was", async () => {
      expect(await pageZoom()).toBe(1);
    });

    test("keeps the ticket under the fingers there", async () => {
      const after = await middle("CHK-2");
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(2);
    });

    test("takes the picture straight to the fingers, without easing after them", async () => {
      expect(await world().evaluate((el) => getComputedStyle(el).transitionProperty)).toBe("transform");
      expect(await world().evaluate((el) => el.getAnimations().length)).toBe(0);
    });
  });

  describe("fingers spread far apart", () => {
    beforeEach(async () => pinch(await middle("CHK-2"), 40, 400));

    test("stops at two and a half times", async () => {
      expect(await scale()).toBe(2.5);
    });
  });

  describe("fingers brought together, when the whole factory already fits", () => {
    beforeEach(async () => pinch(await middle("CHK-2"), 300, 60));

    test("goes no further out than where it started", async () => {
      expect(await scale()).toBe(start);
    });
  });

  describe("and then a live update", () => {
    let zoomed: number;

    beforeEach(async () => {
      await pinch(await middle("CHK-2"), 100, 160);
      zoomed = await scale();
      await update((s) => void (s.features[0]!.cards.find((c) => c.key === "CHK-3")!.title = "Receipts go out by email"));
    });

    test("keeps the zoom", async () => {
      expect(await scale()).toBe(zoomed);
    });
  });

  describe("and then the iPad turned on its side", () => {
    beforeEach(async () => {
      await pinch(await middle("CHK-2"), 100, 200);
      const zoomed = (await scale()).toFixed(4);
      await page.setViewportSize(IPAD_SIDE);
      await page.waitForFunction((was) => (document.querySelector(".ge-world") as HTMLElement).dataset.scale !== was, zoomed);
    });

    test("starts again from the whole factory", async () => {
      expect(await scale()).toBeLessThan(1.2);
    });
  });
});

describe("A card, by how far in the picture is", () => {
  describe("at the start", () => {
    beforeEach(() => open({ viewport: IPAD_UPRIGHT, touch: true }));

    test("shows its title", async () => {
      expect(await node("CHK-2").locator(".ge-title").isVisible()).toBe(true);
    });

    test("keeps the rest back", async () => {
      expect(await node("CHK-2").locator(".ge-extra").isVisible()).toBe(false);
    });
  });

  describe("pinched in close", () => {
    beforeEach(async () => {
      await open({ viewport: IPAD_UPRIGHT, touch: true });
      await pinch(await middle("CHK-2"), 60, 300);
    });

    test("is drawn in full", async () => {
      expect(await detail()).toBe("more");
    });

    test("says its status, and how many tickets it frees", async () => {
      expect(await node("CHK-2").locator(".ge-extra span").nth(0).textContent()).toBe("To Do · frees 2");
    });

    test("says whose move it is, and why", async () => {
      expect(await node("CHK-2").locator(".ge-extra span").nth(1).textContent()).toBe("A person: Review is a human gate");
    });

    test("says its PR's CI and that an agent is on it", async () => {
      expect(await node("CHK-2").locator(".ge-extra span").nth(2).textContent()).toBe("PR #12 CI green · agent at work");
    });

    test("keeps its text the size it was on screen, rather than growing it", async () => {
      const size = await node("CHK-2").locator(".ge-title").evaluate((el) => el.getBoundingClientRect().height / el.getClientRects().length);
      expect(size).toBeLessThan(40);
    });
  });
});

describe("Keys and Titles, on an upright iPad with forty tickets", () => {
  describe("on Titles", () => {
    beforeEach(() => open({ graph: FORTY, viewport: IPAD_UPRIGHT, touch: true, cards: "titles" }));

    test("starts where a title can be read", async () => {
      expect(await scale()).toBe(0.7);
    });

    describe("pinched all the way out", () => {
      beforeEach(async () => pinch(await middle("T3"), 300, 30));

      test("fits the whole factory's width", async () => {
        expect(await stage().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      });

      test("shows each card's key alone", async () => {
        expect(await detail()).toBe("keys");
      });
    });
  });

  describe("on Keys", () => {
    beforeEach(() => open({ graph: FORTY, viewport: IPAD_UPRIGHT, touch: true, cards: "keys" }));

    test("starts with the whole factory's width in view", async () => {
      expect(await stage().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    });

    test("shows each card's key alone", async () => {
      expect(await node("T3").locator(".ge-title").isVisible()).toBe(false);
    });
  });
});

describe("A key, zoomed out", () => {
  beforeEach(() => open({ viewport: IPAD_UPRIGHT, touch: true, cards: "keys" }));

  describe("on a ticket from the factory's own project", () => {
    test("is just its number", async () => {
      expect(await node("CHK-2").locator(".ge-key").innerText()).toBe("2");
    });
  });

  describe("on a ticket from another project", () => {
    test("keeps the project", async () => {
      expect(await node("PAY-1").locator(".ge-key").innerText()).toBe("PAY-1");
    });
  });
});

describe("A double tap on the picture's background", () => {
  let start: number;

  beforeEach(async () => {
    await open({ viewport: IPAD_UPRIGHT, touch: true });
    start = await scale();
    await doubleTapBackground();
  });

  test("goes in close enough to show each card in full", async () => {
    expect(await detail()).toBe("more");
  });

  describe("and another", () => {
    beforeEach(doubleTapBackground);

    test("comes back out to the start", async () => {
      expect(await scale()).toBe(start);
    });
  });
});

describe("Ctrl and the wheel, as a trackpad's pinch arrives in Chrome", () => {
  let start: number;

  beforeEach(async () => {
    await open({ viewport: IPAD_SIDE });
    start = await scale();
    const at = await middle("CHK-2");
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -200);
    await page.keyboard.up("Control");
    await page.waitForFunction((was) => (document.querySelector(".ge-world") as HTMLElement).dataset.scale !== was, start.toFixed(4));
  });

  test("zooms the picture in", async () => {
    expect(await scale()).toBeGreaterThan(start);
  });

  test("leaves the page itself as it was", async () => {
    expect(await pageZoom()).toBe(1);
  });
});
