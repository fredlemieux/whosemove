// The line under the picture folds away to one row of counts, and the picture takes the room it gave up. This device
// remembers the choice. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import { BIG_GRAPH, BIG_HASH } from "../fixtures/big-factory";
import { open, page, scale, token, update, world } from "./gods-eye.harness";

const LAPTOP = { width: 1512, height: 860 };
const big = { graph: BIG_GRAPH, hash: BIG_HASH, viewport: LAPTOP } as const;

const heading = () => page.locator(".ge-linehead");
const bays = () => page.locator(".ge-bays");
const counts = () => page.locator(".ge-linesum");
const stageHeight = () => page.locator(".ge-stage").evaluate((el) => el.clientHeight);
/** The stage has been sized and the camera has stopped, so the picture is drawn where it will stay. */
async function settled() {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await world().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
}
async function fold() {
  await heading().click();
  await settled();
}

describe("The line under the picture", () => {
  let before: { height: number; scale: number };

  beforeEach(async () => {
    await open(big);
    await settled();
    before = { height: await stageHeight(), scale: await scale() };
  });

  describe("on a device that hasn't folded it", () => {
    test("says its bays are out", async () => {
      expect(await heading().getAttribute("aria-expanded")).toBe("true");
    });

    test("shows its bays", async () => {
      expect(await bays().isVisible()).toBe(true);
    });

    test("has a heading named for the line alone", async () => {
      expect(await page.getByRole("button", { name: "The line", exact: true }).count()).toBe(1);
    });

    test("keeps its counts out of the way", async () => {
      expect(await counts().isVisible()).toBe(false);
    });
  });

  describe("once its heading is clicked", () => {
    beforeEach(fold);

    test("says its bays are folded away", async () => {
      expect(await heading().getAttribute("aria-expanded")).toBe("false");
    });

    test("hides its bays", async () => {
      expect(await bays().isVisible()).toBe(false);
    });

    test("counts each station's tickets in one row", async () => {
      expect(await counts().textContent()).toBe("Hold 0 · Build 0 · Review 0 · Merge 0");
    });

    test("gives the picture's stage the room", async () => {
      expect(await stageHeight()).toBeGreaterThan(before.height);
    });

    test("zooms the picture in to fill it", async () => {
      expect(await scale()).toBeGreaterThan(before.scale);
    });

    describe("then the factory is read again", () => {
      beforeEach(() => update((s) => s.features[0]!.cards[0]!.title += " (read again)"));

      test("is still folded", async () => {
        expect(await heading().getAttribute("aria-expanded")).toBe("false");
      });
    });

    describe("then the page is loaded again", () => {
      beforeEach(async () => {
        await page.reload();
        await page.locator("#factory-view [data-key]").first().waitFor({ state: "attached" });
      });

      test("is still folded", async () => {
        expect(await heading().getAttribute("aria-expanded")).toBe("false");
      });
    });

    describe("then clicked again", () => {
      beforeEach(fold);

      test("brings its bays back", async () => {
        expect(await bays().isVisible()).toBe(true);
      });

      test("gives the stage back the height it had", async () => {
        expect(await stageHeight()).toBe(before.height);
      });

      test("puts the picture back at the zoom it had", async () => {
        expect(await scale()).toBe(before.scale);
      });
    });
  });

  describe("folded from the keyboard", () => {
    beforeEach(async () => {
      await heading().focus();
      await page.keyboard.press("Enter");
      await settled();
    });

    test("folds", async () => {
      expect(await heading().getAttribute("aria-expanded")).toBe("false");
    });

    test("keeps the focus on its heading", async () => {
      expect(await page.evaluate(() => document.activeElement?.classList.contains("ge-linehead"))).toBe(true);
    });

    describe("then opened with the space bar", () => {
      beforeEach(async () => {
        await page.keyboard.press(" ");
        await settled();
      });

      test("opens", async () => {
        expect(await heading().getAttribute("aria-expanded")).toBe("true");
      });
    });
  });

  describe("folded while zoomed in, so the navigator shows", () => {
    const map = () => page.locator(".ge-plate > .ge-map");
    /** The navigator's box round what's in view, and the stage, each as its height over its width. */
    const shapes = async () => ({
      box: await map().evaluate((el) => {
        const view = el.querySelector(".ge-map-view")!;
        return Number(view.getAttribute("height")) / Number(view.getAttribute("width"));
      }),
      stage: await page.locator(".ge-stage").evaluate((el) => el.clientHeight / el.clientWidth),
    });

    beforeEach(async () => {
      const box = (await page.locator(".ge-stage").boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down("Control");
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -60);
      await page.keyboard.up("Control");
      await settled();
      await fold();
    });

    test("still shows the navigator", async () => {
      expect(await map().isVisible()).toBe(true);
    });

    test("keeps the navigator's box the shape of the taller stage", async () => {
      const { box, stage } = await shapes();
      expect(box).toBeCloseTo(stage, 2);
    });
  });
});

describe("The line, folded on a factory with tickets at its stations", () => {
  beforeEach(async () => {
    await open();
    await fold();
  });

  test("counts the tickets held, then each station's in order", async () => {
    expect(await counts().textContent()).toBe("Hold 2 · Build 0 · Review 1 · Merge 0");
  });
});

describe("The line, folded in the dark theme", () => {
  beforeEach(async () => {
    await open(big);
    await page.emulateMedia({ colorScheme: "dark" });
    await fold();
  });

  test("writes its counts in the dark theme's ink", async () => {
    expect(await counts().evaluate((el) => getComputedStyle(el).color)).toBe(await token("--ink-2"));
  });
});
