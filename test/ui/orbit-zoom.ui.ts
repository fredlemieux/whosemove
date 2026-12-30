// The orbit chart's zoom in a real browser: a pinch zooms the chart rather than the page, and close in a planet
// writes its title. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import { CHECKOUT_HASH, IPAD_SIDE, IPAD_UPRIGHT, open, page, pinch, planet, sky } from "./gods-eye.harness";

const zoom = async () => Number(await sky().getAttribute("data-zoom") ?? 1);
const legend = () => page.locator(".go-legend");
const pageZoom = () => page.evaluate(() => visualViewport!.scale);
/** Two frames on: a resize has been seen and answered by then. */
const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const middle = async (key: string) => {
  const b = (await planet(key).locator(".go-body").boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

describe("A pinch on the orbit chart, on an iPad on its side", () => {
  beforeEach(() => open({ viewport: IPAD_SIDE, touch: true, picture: "orbit", cards: "keys" }));

  test("starts with the whole chart in view", async () => {
    expect(await zoom()).toBe(1);
  });

  test("leaves the key to the chart unfaded", async () => {
    expect(await legend().evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  });

  test("hides the titles with Keys on", async () => {
    expect(await planet("CHK-10").locator(".go-title").isVisible()).toBe(false);
  });

  describe("fingers spread to twice as far apart", () => {
    let before: { x: number; y: number };

    beforeEach(async () => {
      before = await middle("CHK-2");
      await pinch(before, 100, 200);
    });

    test("zooms the chart in twice as far", async () => {
      expect(await zoom()).toBeCloseTo(2, 2);
    });

    test("leaves the page itself as it was", async () => {
      expect(await pageZoom()).toBe(1);
    });

    test("keeps the planet under the fingers there", async () => {
      const after = await middle("CHK-2");
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(2);
    });

    test("fades the key to the chart, which sat over it", async () => {
      await legend().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      expect(await legend().evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
    });

    test("writes a planet's title where there's room, Keys or not", async () => {
      expect(await planet("CHK-2").locator(".go-title").isVisible()).toBe(true);
    });
  });

  describe("fingers spread far apart", () => {
    beforeEach(async () => pinch(await middle("CHK-2"), 40, 400));

    test("stops once the chart is 3200px across, where a planet has room to say everything", async () => {
      const frame = (await page.locator(".go-scroll").boundingBox())!;
      expect(Math.min(frame.width, frame.height) * await zoom()).toBeCloseTo(3200, 0);
    });
  });

  describe("fingers pinched together", () => {
    beforeEach(async () => pinch(await middle("CHK-2"), 300, 60));

    test("goes no further out than the whole chart", async () => {
      expect(await zoom()).toBe(1);
    });
  });

  describe("zoomed in, then turned upright", () => {
    beforeEach(async () => {
      await pinch(await middle("CHK-2"), 100, 200);
      await page.setViewportSize(IPAD_UPRIGHT);
      await frames();
    });

    test("shows the whole chart again", async () => {
      expect(await zoom()).toBe(1);
    });
  });

  describe("zoomed in, then over to God's-eye and back", () => {
    beforeEach(async () => {
      await pinch(await middle("CHK-2"), 100, 200);
      await page.locator('[data-picture="gods-eye"]').tap();
      await page.locator('[data-picture="orbit"]').tap();
      await sky().waitFor();
      await frames();
    });

    test("keeps the zoom", async () => {
      expect(await zoom()).toBeCloseTo(2, 2);
    });
  });

  describe("zoomed in, then into a ticket and back", () => {
    beforeEach(async () => {
      await pinch(await middle("CHK-2"), 100, 200);
      await page.evaluate((hash) => (location.hash = hash), `${CHECKOUT_HASH}&ticket=CHK-3`);
      await sky().waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await sky().waitFor();
      await frames();
    });

    test("keeps the zoom", async () => {
      expect(await zoom()).toBeCloseTo(2, 2);
    });
  });
});
