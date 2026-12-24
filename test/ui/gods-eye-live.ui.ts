// The god's-eye view in a real browser: what a live update keeps and what it changes. What it draws is in
// gods-eye.ui.ts, and its taps and keys in gods-eye-moves.ui.ts. Run with `bun run test:ui` (needs
// `bunx playwright install chromium` once).
import { beforeEach, describe, expect, test } from "bun:test";
import { BODY, CHECKOUT_HASH, classes, crumb, IPAD_SIDE, node, nodesWith, open, page, scale, served, update, world } from "./gods-eye.harness";

const ticketView = () => page.locator(".ge-ticket");
const panel = () => page.locator(".ge-region");
const wave = (n: number) => page.locator(`.ge-wave[data-wave="${n}"]`);
const camera = () => page.locator(".ge-stage").evaluate((el) => [Math.round(el.scrollLeft), Math.round(el.scrollTop)]);
/** Selects a ticket without going anywhere, by its dot on the critical path. */
const selectOnPath = (key: string) => page.locator(`.ge-chain button[data-sel="${key}"]`).click();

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
