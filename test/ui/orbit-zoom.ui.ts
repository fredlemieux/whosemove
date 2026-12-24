// The orbit chart's zoom in a real browser: a pinch zooms the chart rather than the page, and close in every planet
// writes its title. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import { IPAD_SIDE, open, page, pinch, planet, sky } from "./gods-eye.harness";

const zoom = async () => Number(await sky().getAttribute("data-zoom") ?? 1);
const pageZoom = () => page.evaluate(() => visualViewport!.scale);
const middle = async (key: string) => {
  const b = (await planet(key).locator(".go-body").boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

describe("A pinch on the orbit chart, on an iPad on its side", () => {
  beforeEach(() => open({ viewport: IPAD_SIDE, touch: true, picture: "orbit", cards: "keys" }));

  test("starts with the whole chart in view", async () => {
    expect(await zoom()).toBe(1);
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

    test("writes every planet's title, Keys or not", async () => {
      expect(await planet("CHK-2").locator(".go-title").isVisible()).toBe(true);
    });
  });

  describe("fingers spread far apart", () => {
    beforeEach(async () => pinch(await middle("CHK-2"), 40, 400));

    test("stops at three times as close", async () => {
      expect(await zoom()).toBe(3);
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
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForFunction(() => document.querySelector(".go-sky")?.getAttribute("data-zoom") === "1.0000");
    });

    test("shows the whole chart again", async () => {
      expect(await zoom()).toBe(1);
    });
  });
});
