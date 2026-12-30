// A ticket's key and the box round it, wherever a factory picture draws them: the key goes to the ticket in its
// tracker, in a new tab, and the box opens the ticket's view. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Locator } from "playwright";
import { BIG_GRAPH, BIG_HASH } from "../fixtures/big-factory";
import { address, BESIDE_KEY, BODY, catchLinks, CHECKOUT_HASH, followed, node, open, page, planet, world } from "./gods-eye.harness";

const LAPTOP = { width: 1512, height: 860 };
const ticketUrl = (key: string) => `https://tracker.test/browse/${key}`;
const ticketView = () => page.locator(".ge-ticket");
const tileTicket = (key: string) => page.locator(`.ge-tile.next .ge-it[data-sel="${key}"]`);
const token = (key: string) => page.locator(`.ge-tok[data-sel="${key}"]`);
/** How much of the line through a link's middle, top to bottom, is the link's to a pointer. */
const tallToAPointer = (link: Locator) =>
  link.evaluate((a) => {
    a.scrollIntoView({ block: "center" });
    const box = a.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const middle = box.top + box.height / 2;
    let tall = 0;
    for (let dy = -30; dy <= 30; dy++) if (document.elementFromPoint(x, middle + dy)?.closest("a") === a) tall++;
    return tall;
  });
/** The stage has been sized and the camera has stopped, so the picture is drawn where it will stay. */
async function settled() {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await world().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));
}

describe("A card in the god's-eye picture, showing its title", () => {
  beforeEach(async () => {
    await open();
    await catchLinks();
    await settled();
  });

  test("has a key at least 24px tall to a pointer", async () => {
    expect(await tallToAPointer(node("CHK-3").locator("a.ge-key"))).toBeGreaterThanOrEqual(24);
  });

  test("has a key the keyboard can reach", async () => {
    expect(await node("CHK-3").locator("a.ge-key").evaluate((a) => (a as HTMLElement).tabIndex)).toBe(0);
  });

  describe("clicked on its key", () => {
    beforeEach(() => node("CHK-3").locator("a.ge-key").click());

    test("goes to the ticket in its tracker", async () => {
      expect(await followed()).toBe(ticketUrl("CHK-3"));
    });

    test("stays on the picture", async () => {
      expect(await address()).toBe(CHECKOUT_HASH);
    });
  });

  describe("clicked anywhere else on it", () => {
    beforeEach(async () => {
      await node("CHK-3").click({ position: BODY });
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });
  });
});

describe("A card in the god's-eye picture, showing its key alone", () => {
  /** The card's bottom right corner, clear of its key. */
  const corner = async (key: string) => {
    const box = (await node(key).boundingBox())!;
    return { x: box.width - 6, y: box.height - 4 };
  };

  beforeEach(async () => {
    await open({ cards: "keys" });
    await catchLinks();
    await settled();
  });

  test("is drawn where a card has room for its key alone", async () => {
    expect(await world().getAttribute("data-detail")).toBe("keys");
  });

  test("has a key that opens in a new tab", async () => {
    expect(await node("CHK-3").locator("a.ge-key").getAttribute("target")).toBe("_blank");
  });

  test("has a key at least 24px tall to a pointer", async () => {
    expect(await tallToAPointer(node("CHK-3").locator("a.ge-key"))).toBeGreaterThanOrEqual(24);
  });

  describe("clicked on its key", () => {
    beforeEach(() => node("CHK-3").locator("a.ge-key").click());

    test("goes to the ticket in its tracker", async () => {
      expect(await followed()).toBe(ticketUrl("CHK-3"));
    });
  });

  describe("clicked beside its key", () => {
    beforeEach(async () => {
      await node("CHK-3").click({ position: await corner("CHK-3") });
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });
  });
});

describe("A card in a big factory's god's-eye picture, showing its number alone", () => {
  const FIRST = BIG_GRAPH.tickets[0]!.key;

  beforeEach(async () => {
    await open({ graph: BIG_GRAPH, hash: BIG_HASH, viewport: LAPTOP });
    await catchLinks();
    await settled();
  });

  test("is drawn where a card has room for its number alone", async () => {
    expect(await world().getAttribute("data-detail")).toBe("far");
  });

  test("has a number as tall to a pointer as the card is", async () => {
    const card = (await node(FIRST).boundingBox())!;
    expect(await tallToAPointer(node(FIRST).locator("a.ge-key"))).toBeGreaterThanOrEqual(Math.floor(card.height) - 2);
  });

  describe("clicked on its number", () => {
    beforeEach(() => node(FIRST).locator("a.ge-key").click());

    test("goes to the ticket in its tracker", async () => {
      expect(await followed()).toBe(ticketUrl(FIRST));
    });
  });

  describe("its button, pressed with Enter", () => {
    beforeEach(async () => {
      await node(FIRST).locator(".ge-hit").focus();
      await page.keyboard.press("Enter");
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${BIG_HASH}&ticket=${FIRST}`);
    });
  });
});

describe("A ticket in a tile above the picture", () => {
  beforeEach(async () => {
    await open();
    await catchLinks();
  });

  test("has a key that opens in a new tab", async () => {
    expect(await tileTicket("CHK-5").locator("a").getAttribute("target")).toBe("_blank");
  });

  test("has a key at least 24px tall to a pointer", async () => {
    expect(await tallToAPointer(tileTicket("CHK-5").locator("a"))).toBeGreaterThanOrEqual(24);
  });

  test("holds no link inside its button", async () => {
    expect(await tileTicket("CHK-5").locator("button a").count()).toBe(0);
  });

  describe("clicked on its key", () => {
    beforeEach(() => tileTicket("CHK-5").locator("a").click());

    test("goes to the ticket in its tracker", async () => {
      expect(await followed()).toBe(ticketUrl("CHK-5"));
    });

    test("stays on the picture", async () => {
      expect(await address()).toBe(CHECKOUT_HASH);
    });
  });

  describe("clicked beside its key", () => {
    beforeEach(async () => {
      await tileTicket("CHK-5").click({ position: BESIDE_KEY });
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-5`);
    });
  });

  describe("its button, pressed with Enter", () => {
    beforeEach(async () => {
      await tileTicket("CHK-5").locator("button").focus();
      await page.keyboard.press("Enter");
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-5`);
    });
  });
});

describe("A ticket's token in a bay on the line", () => {
  beforeEach(async () => {
    await open();
    await catchLinks();
  });

  test("has a key that opens in a new tab", async () => {
    expect(await token("CHK-2").locator("a").getAttribute("target")).toBe("_blank");
  });

  test("has a key at least 24px tall to a pointer", async () => {
    expect(await tallToAPointer(token("CHK-2").locator("a"))).toBeGreaterThanOrEqual(24);
  });

  test("names its button for the ticket's view", async () => {
    expect(await token("CHK-2").locator("button").getAttribute("aria-label")).toStartWith("Ticket view for CHK-2");
  });

  describe("clicked on its key", () => {
    beforeEach(() => token("CHK-2").locator("a").click());

    test("goes to the ticket in its tracker", async () => {
      expect(await followed()).toBe(ticketUrl("CHK-2"));
    });

    test("doesn't zoom to its bay", async () => {
      expect(await page.locator(".ge-region.on").count()).toBe(0);
    });
  });

  describe("clicked beside its key", () => {
    beforeEach(async () => {
      await token("CHK-2").click({ position: BESIDE_KEY });
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });
  });

  describe("its button, pressed with Enter", () => {
    beforeEach(async () => {
      await token("CHK-2").locator("button").focus();
      await page.keyboard.press("Enter");
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-2`);
    });
  });
});

describe("A planet on the orbit chart", () => {
  const keyLink = (key: string) => planet(key).locator("a.go-keylink");

  beforeEach(async () => {
    await open({ picture: "orbit" });
    await catchLinks();
    await planet("CHK-3").locator(".go-body").hover(); // its name is written, whatever room there was
  });

  test("has a key that goes to the ticket in its tracker", async () => {
    expect(await keyLink("CHK-3").getAttribute("href")).toBe(ticketUrl("CHK-3"));
  });

  test("has a key that opens in a new tab", async () => {
    expect(await keyLink("CHK-3").getAttribute("target")).toBe("_blank");
  });

  test("has a key 24px tall to a pointer, where its name has room", async () => {
    expect(Math.round((await keyLink("CHK-5").locator(".go-hit").boundingBox())!.height)).toBe(24);
  });

  describe("clicked on its key", () => {
    beforeEach(() => keyLink("CHK-3").locator(".go-key").click());

    test("goes to the ticket in its tracker", async () => {
      expect(await followed()).toBe(ticketUrl("CHK-3"));
    });

    test("stays on the chart", async () => {
      expect(await address()).toBe(CHECKOUT_HASH);
    });
  });

  describe("clicked on its disc", () => {
    beforeEach(async () => {
      await planet("CHK-3").locator(".go-body").click();
      await ticketView().waitFor();
    });

    test("opens the ticket's view", async () => {
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
    });
  });

  describe("Tab from it", () => {
    beforeEach(async () => {
      await planet("CHK-3").focus();
      await page.keyboard.press("Tab");
    });

    test("reaches its key", async () => {
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("CHK-3: open the ticket");
    });
  });
});
