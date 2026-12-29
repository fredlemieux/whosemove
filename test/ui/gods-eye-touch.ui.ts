// A god's-eye card to a finger and to a keyboard: its own button holds no other, and its › is 44px to a finger
// however far the picture is zoomed. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import { IPAD_UPRIGHT, node, open, openedOnMac, page, world } from "./gods-eye.harness";

const PR_12 = "https://code.test/acme/app/pull/12";
const settled = () => world().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));
/** What a finger landing `dx` pixels left of the ›'s middle would land on. */
const leftOfOpen = async (key: string, dx: number) => {
  await settled();
  const b = (await node(key).locator(".ge-open").boundingBox())!;
  return page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.className ?? "", [b.x + b.width / 2 - dx, b.y + b.height / 2]);
};

describe("A card in the god's-eye picture", () => {
  beforeEach(() => open());

  test("isn't a button itself, so the buttons in it aren't inside one", async () => {
    expect(await node("CHK-2").getAttribute("role")).toBeNull();
  });

  test("has a button of its own that names the ticket", async () => {
    expect(await node("CHK-2").locator(".ge-hit").getAttribute("aria-label")).toStartWith("CHK-2: Payment form posts to the new service.");
  });

  test("holds no button or link inside its own button", async () => {
    expect(await page.locator(".ge-hit :is(button, a)").count()).toBe(0);
  });

  describe("its button, pressed with Enter", () => {
    beforeEach(async () => {
      await node("CHK-2").locator(".ge-hit").focus();
      await page.keyboard.press("Enter");
      await page.locator("#toast:not([hidden])").filter({ hasText: "#12" }).waitFor();
    });

    test("does what a click on the card does", () => {
      expect(openedOnMac).toEqual([PR_12]);
    });
  });
});

describe("A card's ›, to a finger on an upright iPad", () => {
  beforeEach(() => open({ viewport: IPAD_UPRIGHT, touch: true }));

  test("is hit by a finger landing 18px from its middle, past what it looks", async () => {
    expect(await leftOfOpen("CHK-2", 18)).toBe("ge-open");
  });

  test("isn't hit by one landing 30px from it, on the card", async () => {
    expect(await leftOfOpen("CHK-2", 30)).toBe("ge-hit");
  });
});
