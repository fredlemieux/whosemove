// Jump to…: the overlay ⌘K, the header's search field and its Tools button open. Empty it's a hub of recent places,
// tools and views; typed into, it finds tickets, tools and views; ">" lists commands. Then the header's Back and
// Forward. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import { address, CHECKOUT_HASH, GRAPH, type LinkTool, open, openedTabs, page, PHONE, ranOnMac, TOOL_URL, update } from "./gods-eye.harness";

/** On a Mac, so ⌘K opens it wherever the tests run. */
const MAC = { platform: "MacIntel" } as const;
/** Great Scott answers, shown as a tab; Logs is configured but isn't answering. */
const TOOLS: { tool: "tab"; linkTools: LinkTool[]; platform: "MacIntel" } = { tool: "tab", linkTools: [{ id: "logs", name: "Logs", links: {}, up: false }], ...MAC };

const overlay = () => page.locator("#jump");
const box = () => page.locator("#jump .jump-box");
const titles = () => page.locator("#jump .jump-title").allTextContents();
const labelsIn = (group: string) => page.locator(`#jump .g-${group} .jump-label`).allTextContents();
const option = (text: string) => page.locator("#jump .jump-opt", { hasText: text });
const lit = () => page.locator('#jump .jump-opt[aria-selected="true"]');
const focusInside = () => page.evaluate(() => !!document.activeElement?.closest("#jump"));
const focusedId = () => page.evaluate(() => document.activeElement?.id ?? "");
const isOpen = () => overlay().isVisible();

/** Goes to Your moves, as the name at the top left does. */
async function toYourMoves() {
  await page.locator("#home").click();
  await page.locator("main").waitFor();
}

/** Opens it with ⌘K and types `text`. */
async function search(text: string) {
  await page.keyboard.press("Meta+k");
  await page.keyboard.type(text);
}

describe("Jump to…", () => {
  describe("opened with ⌘K", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.keyboard.press("Meta+k");
    });

    test("shows the overlay", async () => {
      expect(await isOpen()).toBe(true);
    });

    test("puts the focus in its search box", async () => {
      expect(await focusedId()).toBe("jump-q");
    });

    describe("then Escape", () => {
      beforeEach(() => page.keyboard.press("Escape"));

      test("closes the overlay", async () => {
        expect(await isOpen()).toBe(false);
      });

      test("takes the focus out of it", async () => {
        expect(await focusInside()).toBe(false);
      });

      test("leaves the factory on show, rather than stepping out of it", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });
    });

    describe("then Tab, again and again", () => {
      beforeEach(async () => {
        for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
      });

      test("keeps the focus inside the overlay", async () => {
        expect(await focusInside()).toBe(true);
      });
    });

    describe("then Shift+Tab, again and again", () => {
      beforeEach(async () => {
        for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+Tab");
      });

      test("keeps the focus inside the overlay", async () => {
        expect(await focusInside()).toBe(true);
      });
    });

    describe("then a click beside it", () => {
      beforeEach(() => page.mouse.click(10, 700));

      test("closes the overlay", async () => {
        expect(await isOpen()).toBe(false);
      });
    });

    describe("then its close button", () => {
      beforeEach(() => page.locator("#jump-close").click());

      test("closes the overlay", async () => {
        expect(await isOpen()).toBe(false);
      });
    });
  });

  describe("opened with Ctrl+K, on a computer that isn't a Mac", () => {
    beforeEach(async () => {
      await open({ ...TOOLS, platform: "Win32" });
      await page.keyboard.press("Control+k");
    });

    test("shows the overlay", async () => {
      expect(await isOpen()).toBe(true);
    });
  });

  describe("Control+K on a Mac", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.keyboard.press("Control+k");
    });

    test("is left to text boxes, where it deletes to the end of the line, rather than opening the overlay", async () => {
      expect(await isOpen()).toBe(false);
    });
  });

  describe("opened from the header's Jump to… field", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.locator("#jump-open").click();
    });

    test("puts the focus in its search box", async () => {
      expect(await focusedId()).toBe("jump-q");
    });

    describe("then Escape", () => {
      beforeEach(() => page.keyboard.press("Escape"));

      test("gives the focus back to the field", async () => {
        expect(await focusedId()).toBe("jump-open");
      });
    });
  });

  describe("empty, with nothing visited yet and the first tool not answering", () => {
    beforeEach(async () => {
      await open({ linkTools: [{ id: "logs", name: "Logs", links: {}, up: false }, { id: "evals", name: "Evals", links: {} }], ...MAC });
      await page.keyboard.press("Meta+k");
    });

    test("lights the first tool that answers, so Enter opens something", async () => {
      expect(await lit().locator(".jump-label").textContent()).toBe("Evals");
    });

    test("says a tool without a tab opens on its own", async () => {
      expect(await option("Evals").locator(".jump-hint").textContent()).toBe("opens on its own ↗");
    });
  });

  describe("with a ticket lit when the state changes under it", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("CHK");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await lit().filter({ hasText: "CHK-5" }).waitFor();
      await update((s) => {
        s.features[0]!.cards = s.features[0]!.cards.filter((c) => c.key !== "CHK-1"); // a ticket listed above it goes
      });
    });

    test("keeps the same ticket lit", async () => {
      expect(await lit().locator(".jump-key").textContent()).toBe("CHK-5");
    });

    test("keeps what was typed", async () => {
      expect(await page.locator("#jump-q").inputValue()).toBe("CHK");
    });
  });

  describe("with a live update between pressing a row and letting go", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await toYourMoves();
      await page.keyboard.press("Meta+k");
      const row = await page.locator("#jump .g-recent .jump-opt").first().boundingBox();
      await page.mouse.move(row!.x + row!.width / 2, row!.y + row!.height / 2);
      await page.mouse.down();
      await page.evaluate(() => (window as unknown as { jumpTo: { refresh(): void } }).jumpTo.refresh());
      await page.mouse.up();
    });

    test("still goes where the row says", async () => {
      await page.waitForFunction((hash) => location.hash === hash, CHECKOUT_HASH);
      expect(await address()).toBe(CHECKOUT_HASH);
    });
  });

  describe("with a live update moving the rows while a finger is on one", () => {
    beforeEach(async () => {
      await open({ ...TOOLS, viewport: PHONE, touch: true });
      await search("CHK");
      const row = await option("CHK-5").first().boundingBox();
      const finger = [{ x: row!.x + row!.width / 2, y: row!.y + row!.height / 2, id: 1 }];
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: finger });
      await update((s) => {
        s.features[0]!.cards = s.features[0]!.cards.filter((c) => c.key !== "CHK-1"); // the rows under it move up one
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();
    });

    test("opens the row the finger was on, not the one moved under it", async () => {
      await page.waitForFunction(() => location.hash.includes("ticket="));
      expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-5`);
    });
  });

  describe("with a live update while a row that can't open is pressed", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.keyboard.press("Meta+k");
      const row = await option("Logs").boundingBox();
      await page.mouse.move(row!.x + row!.width / 2, row!.y + row!.height / 2);
      await page.mouse.down();
      await page.evaluate(() => {
        localStorage.setItem("whosemove.recent", JSON.stringify([{ id: "view:factories", icon: "view", hash: "#factory", label: "Factory list" }]));
        (window as unknown as { jumpTo: { refresh(): void } }).jumpTo.refresh();
      });
      await page.mouse.up();
    });

    test("shows the update once it's let go", async () => {
      await page.locator("#jump .g-recent .jump-opt").first().waitFor();
      expect(await labelsIn("recent")).toEqual(["Factory list"]);
    });
  });

  describe("empty, after a factory was visited", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await toYourMoves();
      await page.keyboard.press("Meta+k");
    });

    test("lists Recent, Tools and Views, in that order", async () => {
      expect(await titles()).toEqual(["Recent", "Tools", "Views"]);
    });

    test("lists the factory visited under Recent", async () => {
      expect(await labelsIn("recent")).toEqual(["Checkout v2"]);
    });

    test("lists every configured tool", async () => {
      expect(await labelsIn("tools")).toEqual(["Great Scott", "Logs"]);
    });

    test("puts a lit dot on a tool that answers", async () => {
      expect(await option("Great Scott").locator(".jump-dot.up").count()).toBe(1);
    });

    test("greys out a tool that isn't answering", async () => {
      expect(await option("Logs").getAttribute("aria-disabled")).toBe("true");
    });

    test("says a tool that isn't answering isn't", async () => {
      expect(await option("Logs").locator(".jump-hint").textContent()).toBe("not answering");
    });

    test("says a tool shown as a tab opens here", async () => {
      expect(await option("Great Scott").locator(".jump-hint").textContent()).toBe("opens here");
    });

    test("lists Your moves, the factory list and each factory under Views", async () => {
      expect(await labelsIn("views")).toEqual(["Your moves", "Factory list", "Checkout v2"]);
    });

    test("marks the view on show", async () => {
      expect(await page.locator("#jump .g-views .here .jump-label").textContent()).toBe("Your moves");
    });

    test("lights the first entry", async () => {
      expect(await lit().locator(".jump-label").textContent()).toBe("Checkout v2");
    });

    describe("then the page loaded again", () => {
      beforeEach(async () => {
        await page.reload();
        await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
        await page.keyboard.press("Meta+k");
      });

      test("still lists the factory under Recent", async () => {
        expect(await labelsIn("recent")).toEqual(["Checkout v2"]);
      });
    });

    describe("then a recent place picked", () => {
      beforeEach(() => page.keyboard.press("Enter"));

      test("goes there", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });
    });
  });

  describe("empty, on a factory's picture", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.keyboard.press("Meta+k");
    });

    test("offers Orbit among the views", async () => {
      expect(await labelsIn("views")).toContain("Orbit");
    });

    test("leaves the place on show out of Recent", async () => {
      expect(await labelsIn("recent")).toEqual([]);
    });
  });

  describe("opened from the Tools button", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.locator("#tools-open").click();
    });

    test("lists only the tools", async () => {
      expect(await titles()).toEqual(["Tools"]);
    });

    test("says it's narrowed to the tools", async () => {
      expect(await page.locator("#jump-scope").isVisible()).toBe(true);
    });

    describe("then Backspace in its empty box", () => {
      beforeEach(() => page.keyboard.press("Backspace"));

      test("lists everything again", async () => {
        expect(await titles()).toEqual(["Recent", "Tools", "Views"]);
      });
    });

    describe("then a tool that answers picked", () => {
      beforeEach(async () => {
        await option("Great Scott").click();
        await page.locator("#tool-view").waitFor();
      });

      test("shows the tool under the header", async () => {
        expect(await page.locator("#tool-view").isVisible()).toBe(true);
      });

      test("gives the focus back to the Tools button", async () => {
        expect(await focusedId()).toBe("tools-open");
      });

      describe("then the Tools button again", () => {
        beforeEach(() => page.locator("#tools-open").click());

        test("says the tool is on show", async () => {
          expect(await option("Great Scott").locator(".jump-hint").textContent()).toBe("on show");
        });
      });
    });

    describe("then a tool that isn't answering clicked", () => {
      beforeEach(() => option("Logs").click({ force: true })); // force: Playwright won't click what says it's disabled

      test("stays open", async () => {
        expect(await isOpen()).toBe(true);
      });
    });
  });

  // A tool with its own `open` command launches that on the Mac, from the hub and from a search alike, never a tab.
  describe("listing a tool opened by its own command", () => {
    beforeEach(async () => {
      await open({ tool: "own-open", ...MAC });
      await page.keyboard.press("Meta+k");
    });

    test("says it opens in its own app", async () => {
      expect(await option("Great Scott").locator(".jump-hint").textContent()).toBe("opens in its own app");
    });
  });

  describe("picking a tool opened by its own command, from the hub", () => {
    beforeEach(async () => {
      await open({ tool: "own-open", ...MAC });
      await page.keyboard.press("Meta+k");
      await option("Great Scott").click();
      await page.locator("#toast:not([hidden])").waitFor();
    });

    test("asks the server to run the tool's command", () => {
      expect(ranOnMac).toEqual([`launch '${TOOL_URL}/'`]); // its home page, shell-quoted
    });

    test("opens no browser tab", async () => {
      expect(await openedTabs()).toEqual([]);
    });
  });

  describe("picking a tool opened by its own command, from a search", () => {
    beforeEach(async () => {
      await open({ tool: "own-open", ...MAC });
      await search("scott");
      await page.keyboard.press("Enter");
      await page.locator("#toast:not([hidden])").waitFor();
    });

    test("asks the server to run the tool's command", () => {
      expect(ranOnMac).toEqual([`launch '${TOOL_URL}/'`]); // its home page, shell-quoted
    });

    test("opens no browser tab", async () => {
      expect(await openedTabs()).toEqual([]);
    });
  });

  describe("searching for a factory ticket's key", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await toYourMoves();
      await search("chk-3");
    });

    test("lists that ticket first", async () => {
      expect(await lit().locator(".jump-key").textContent()).toBe("CHK-3");
    });

    test("lists it under Tickets", async () => {
      expect(await titles()).toEqual(["Tickets"]);
    });

    describe("then Enter", () => {
      beforeEach(() => page.keyboard.press("Enter"));

      test("opens the ticket in its factory", async () => {
        expect(await address()).toBe(`${CHECKOUT_HASH}&ticket=CHK-3`);
      });

      test("closes the overlay", async () => {
        expect(await isOpen()).toBe(false);
      });
    });
  });

  describe("searching for words in a ticket's title", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("receipt email");
    });

    test("lists the ticket with those words first", async () => {
      expect(await lit().locator(".jump-label").textContent()).toBe("Receipt email is sent on payment");
    });

    test("underlines the words that matched", async () => {
      expect(await lit().locator(".jump-label mark").allTextContents()).toEqual(["Receipt", "email"]);
    });
  });

  describe("searching for words in a ticket's title that starts with an emoji", () => {
    beforeEach(async () => {
      const tickets = GRAPH.tickets.map((t) => (t.key === "CHK-5" ? { ...t, title: "🧾 Receipt email is sent on payment" } : t));
      await open({ ...TOOLS, graph: { ...GRAPH, tickets } });
      await search("receipt email");
    });

    test("still underlines just the words that matched", async () => {
      expect(await lit().locator(".jump-label mark").allTextContents()).toEqual(["Receipt", "email"]);
    });
  });

  describe("searching for a PR on Your moves", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("PR 15");
    });

    test("lists the PR first", async () => {
      expect(await lit().locator(".jump-key").textContent()).toBe("#15");
    });

    describe("then Enter", () => {
      beforeEach(() => page.keyboard.press("Enter"));

      test("goes to Your moves", async () => {
        expect(await address()).toBe("");
      });

      test("lights up the PR's row", async () => {
        expect(await page.locator('#prs [data-item="CHK-9"]').getAttribute("class")).toContain("flash");
      });
    });
  });

  describe("searching for a tool's name", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("scott");
    });

    test("lists the tool under Tools", async () => {
      expect(await labelsIn("tools")).toEqual(["Great Scott"]);
    });

    describe("then Enter", () => {
      beforeEach(async () => {
        await page.keyboard.press("Enter");
        await page.locator("#tool-view").waitFor();
      });

      test("shows the tool", async () => {
        expect(await page.locator("#tool-view").isVisible()).toBe(true);
      });
    });
  });

  describe("searching for a view's name", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("factory list");
    });

    test("lists the view first", async () => {
      expect(await lit().locator(".jump-label").textContent()).toBe("Factory list");
    });

    describe("then Enter", () => {
      beforeEach(() => page.keyboard.press("Enter"));

      test("goes to the factory list", async () => {
        expect(await address()).toBe("#factory");
      });
    });
  });

  describe("searching for something that matches nothing", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("zzzqqq");
    });

    test("says nothing matches", async () => {
      expect(await page.locator("#jump .jump-none").textContent()).toBe("Nothing matches that.");
    });
  });

  describe("moving through what it found", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search("chk-");
    });

    describe("with ↓", () => {
      beforeEach(() => page.keyboard.press("ArrowDown"));

      test("lights the next entry", async () => {
        expect(await lit().getAttribute("id")).toBe("jump-opt-1");
      });
    });

    describe("with ↑ from the first", () => {
      beforeEach(() => page.keyboard.press("ArrowUp"));

      test("lights the last entry", async () => {
        expect(await lit().getAttribute("id")).toBe(`jump-opt-${(await page.locator("#jump .jump-opt").count()) - 1}`);
      });
    });
  });

  describe("> on Your moves", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await toYourMoves();
      await search(">");
    });

    test("lists only the commands that make sense there", async () => {
      expect(await labelsIn("commands")).toEqual(["Refresh now", "Check for updates", "Copy current URL"]);
    });
  });

  describe("> on a factory's picture", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await search(">");
    });

    test("adds the picture's commands", async () => {
      expect(await labelsIn("commands")).toEqual(["Refresh now", "Check for updates", "Show Orbit", "Fold the line", "Copy current URL"]);
    });

    describe("then Fold the line run", () => {
      beforeEach(async () => {
        await page.keyboard.type("fold");
        await page.keyboard.press("Enter");
      });

      test("folds the line", async () => {
        expect(await page.locator(".ge-linehead").getAttribute("aria-expanded")).toBe("false");
      });
    });

    describe("then Show Orbit run", () => {
      beforeEach(async () => {
        await page.keyboard.type("orbit");
        await page.keyboard.press("Enter");
      });

      test("shows the orbit chart", async () => {
        expect(await page.locator('[data-picture="orbit"]').getAttribute("aria-pressed")).toBe("true");
      });
    });

    describe("then Copy current URL run", () => {
      beforeEach(async () => {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.keyboard.type("copy");
        await page.keyboard.press("Enter");
        await page.locator("#toast:not([hidden])").waitFor();
      });

      test("puts the page's address on the clipboard", async () => {
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await page.evaluate(() => location.href));
      });
    });
  });
});

describe("Back and Forward", () => {
  const back = () => page.locator("#back");
  const forward = () => page.locator("#forward");

  describe("on a page just opened", () => {
    beforeEach(() => open(TOOLS));

    test("can't go back", async () => {
      expect(await back().isDisabled()).toBe(true);
    });

    test("can't go forward", async () => {
      expect(await forward().isDisabled()).toBe(true);
    });
  });

  describe("after going somewhere", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await toYourMoves();
    });

    test("can go back", async () => {
      expect(await back().isEnabled()).toBe(true);
    });

    test("still can't go forward", async () => {
      expect(await forward().isDisabled()).toBe(true);
    });

    describe("then Back", () => {
      beforeEach(async () => {
        await back().click();
        await forward().and(page.locator(":enabled")).waitFor();
      });

      test("returns to where it was", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });

      test("can go forward", async () => {
        expect(await forward().isEnabled()).toBe(true);
      });

      test("can't go back any further", async () => {
        expect(await back().isDisabled()).toBe(true);
      });

      describe("then Forward", () => {
        beforeEach(async () => {
          await forward().click();
          await back().and(page.locator(":enabled")).waitFor();
        });

        test("goes there again", async () => {
          expect(await address()).toBe("");
        });

        test("can't go forward any further", async () => {
          expect(await forward().isDisabled()).toBe(true);
        });
      });

      describe("then ⌃⇧-", () => {
        beforeEach(async () => {
          await page.keyboard.press("Control+Shift+Minus");
          await back().and(page.locator(":enabled")).waitFor();
        });

        test("goes forward", async () => {
          expect(await address()).toBe("");
        });
      });
    });

    describe("then ⌃-", () => {
      beforeEach(async () => {
        await page.keyboard.press("Control+Minus");
        await forward().and(page.locator(":enabled")).waitFor();
      });

      test("goes back", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });
    });

    describe("then the browser's own Back", () => {
      beforeEach(async () => {
        await page.goBack();
        await forward().and(page.locator(":enabled")).waitFor();
      });

      test("still goes back", async () => {
        expect(await address()).toBe(CHECKOUT_HASH);
      });

      test("can't go back any further", async () => {
        expect(await back().isDisabled()).toBe(true);
      });
    });
  });

  describe("after following a link on the page", () => {
    beforeEach(async () => {
      await open(TOOLS);
      await page.locator("#mode-factory").click();
      await page.locator(".frow-open").click();
      await page.locator(".fcrumb b").waitFor();
      await page.keyboard.press("Control+Minus");
      await page.locator(".frow").waitFor();
    });

    test("goes back to the page before the link", async () => {
      expect(await address()).toBe("#factory");
    });

    test("can go forward to it again", async () => {
      expect(await forward().isEnabled()).toBe(true);
    });
  });
});

describe("Back and Forward's shortcuts", () => {
  describe("on a Mac", () => {
    beforeEach(() => open(TOOLS));

    test("Back's tooltip names ⌃-", async () => {
      expect(await page.locator("#back").getAttribute("title")).toBe("Back (⌃-)");
    });

    test("Forward's tooltip names ⌃⇧-", async () => {
      expect(await page.locator("#forward").getAttribute("title")).toBe("Forward (⌃⇧-)");
    });
  });

  describe("on a computer that isn't a Mac", () => {
    beforeEach(async () => {
      await open({ ...TOOLS, platform: "Win32" });
      await toYourMoves();
    });

    test("Back's tooltip names the browser's Alt+←", async () => {
      expect(await page.locator("#back").getAttribute("title")).toBe("Back (Alt+←)");
    });

    test("Forward's tooltip names the browser's Alt+→", async () => {
      expect(await page.locator("#forward").getAttribute("title")).toBe("Forward (Alt+→)");
    });

    test("Ctrl+- is left to zoom out, not taken for Back", async () => {
      const kept = await page.evaluate(() => {
        const e = new KeyboardEvent("keydown", { key: "-", code: "Minus", ctrlKey: true, bubbles: true, cancelable: true });
        return document.body.dispatchEvent(e);
      });
      expect(kept).toBe(true);
    });
  });
});

describe("Jump to… on a phone", () => {
  beforeEach(() => open({ ...TOOLS, viewport: PHONE, touch: true }));

  test("shows the search field as its icon alone", async () => {
    expect(await page.locator("#jump-open .jump-words").isVisible()).toBe(false);
  });

  test("leaves the Tools button out of the header", async () => {
    expect(await page.locator("#tools-open").isVisible()).toBe(false);
  });

  test("keeps Back in the header", async () => {
    expect(await page.locator("#back").isVisible()).toBe(true);
  });

  test("keeps Forward in the header", async () => {
    expect(await page.locator("#forward").isVisible()).toBe(true);
  });

  describe("opened", () => {
    beforeEach(async () => {
      await page.locator("#jump-open").tap();
      await box().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {})); // it slides in
    });

    test("fills the screen", async () => {
      expect(await box().boundingBox()).toEqual({ x: 0, y: 0, width: PHONE.width, height: PHONE.height });
    });

    test("still lists the tools", async () => {
      expect(await labelsIn("tools")).toEqual(["Great Scott", "Logs"]);
    });
  });
});
