// A ticket's view, and the tools it hands its PRs and agents to: any running tool whose config has a page for an agent
// or for a PR's worktree gets a chip on that row, whatever the tool is. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Session } from "../../src/types";
import { CHECKOUT_HASH, focused, type LinkTool, node, open, openedOnMac, openedTabs, page, pr, TOOL_URL } from "./gods-eye.harness";

const TICKET_HASH = `${CHECKOUT_HASH}&ticket=CHK-2`;
const PR_12 = "https://code.test/acme/app/pull/12";
const LOGBOOK: LinkTool = { id: "logbook", name: "Logbook", links: { agent: "/#session={sessionId}" } };
const TRACE: LinkTool = { id: "trace", name: "Trace", links: { agent: "/trace/{sessionId}" } };
const REVIEW: LinkTool = { id: "review", name: "Review", links: { worktree: "/review?branch={branch}" } };
/** CHK-2's agent, with the session id a tool's agent page is found by. */
const AGENT: Session = { workspaceRef: "WS-1", title: "Payment form", cwd: "/w/CHK-2-payment-form", waiting: false, source: "hook", itemKey: "CHK-2", hookSessionId: "sess-1" };
const WORKTREE = { repo: "app", path: "/w/CHK-2-payment-form", branch: "CHK-2-payment-form", lastCommitAt: null };
const WORK = { prs: [pr(12, "CHK-2-payment-form")], sessions: [AGENT], worktrees: [WORKTREE] };

const ticketView = () => page.locator(".ge-ticket");
const agentChips = () => ticketView().locator('.ge-linked:has(.ge-agent) .row-chip');
const prChips = () => ticketView().locator('.ge-linked:has(.ge-pr) .row-chip');
const opened = (path: string) => `${TOOL_URL}${path}`;
async function openTicket(options: Parameters<typeof open>[0]) {
  await open({ hash: TICKET_HASH, ...options });
  await ticketView().waitFor();
}

describe("A ticket's view, at its head", () => {
  beforeEach(() => openTicket({ work: WORK }));

  test("has no button to open the ticket's PR: its key links to the ticket", async () => {
    expect(await ticketView().locator(".ge-thead [data-go]").count()).toBe(0);
  });

  test("still links its key to the ticket", async () => {
    expect(await ticketView().locator(".ge-t1 a.ge-key").getAttribute("href")).toBe("https://tracker.test/browse/CHK-2");
  });

  describe("once left for the picture, with the ticket selected", () => {
    beforeEach(async () => {
      await page.keyboard.press("Escape");
      await node("CHK-2").waitFor();
    });

    test("leaves the side panel's button to open the PR", async () => {
      expect(await page.locator(".ge-dock [data-go]").textContent()).toBe("Open PR #12 ↗");
    });
  });
});

describe("An agent's row in a ticket's view", () => {
  describe("with tools that have a page for an agent", () => {
    beforeEach(() => openTicket({ work: WORK, linkTools: [LOGBOOK, TRACE, REVIEW] }));

    test("has a chip for each of them", async () => {
      expect(await agentChips().allTextContents()).toEqual(["Logbook ↗", "Trace ↗"]);
    });

    test("has chips the keyboard can reach", async () => {
      expect(await agentChips().first().evaluate((el) => el.tagName)).toBe("BUTTON");
    });

    describe("once a chip is clicked", () => {
      beforeEach(async () => {
        await agentChips().filter({ hasText: "Trace" }).click();
        await page.waitForFunction(() => (window as unknown as { openedTabs: string[] }).openedTabs.length > 0);
      });

      test("opens that tool's page for the agent", async () => {
        expect(await openedTabs()).toEqual([opened("/trace/sess-1")]);
      });

      test("leaves the agent where it is", () => {
        expect(focused).toEqual([]);
      });
    });

    describe("once the row itself is clicked", () => {
      beforeEach(async () => {
        await ticketView().locator(".ge-agent").click();
        await page.locator("#toast:not([hidden])").waitFor();
      });

      test("still brings the agent forward", () => {
        expect(focused).toEqual(["WS-1"]);
      });

      test("opens no tool", async () => {
        expect(await openedTabs()).toEqual([]);
      });
    });
  });

  describe("with a tool for agents that isn't running", () => {
    beforeEach(() => openTicket({ work: WORK, linkTools: [{ ...LOGBOOK, up: false }] }));

    test("has no chip", async () => {
      expect(await agentChips().count()).toBe(0);
    });
  });

  describe("with only a tool for worktrees", () => {
    beforeEach(() => openTicket({ work: WORK, linkTools: [REVIEW] }));

    test("has no chip", async () => {
      expect(await agentChips().count()).toBe(0);
    });
  });

  describe("for an agent with no session id of its own", () => {
    beforeEach(() => openTicket({ work: { ...WORK, sessions: [{ ...AGENT, hookSessionId: undefined, source: "stub" }] }, linkTools: [LOGBOOK] }));

    test("has no chip, since no tool could find its page", async () => {
      expect(await agentChips().count()).toBe(0);
    });

    test("is still listed", async () => {
      expect(await ticketView().locator(".ge-agent span").allTextContents()).toEqual(["Payment form"]);
    });
  });
});

describe("A PR's row in a ticket's view", () => {
  describe("with its worktree here, and a tool that has a page for a worktree", () => {
    beforeEach(() => openTicket({ work: WORK, linkTools: [LOGBOOK, REVIEW] }));

    test("has a chip for the tool", async () => {
      expect(await prChips().allTextContents()).toEqual(["Review ↗"]);
    });

    describe("once the chip is clicked", () => {
      beforeEach(async () => {
        await prChips().click();
        await page.waitForFunction(() => (window as unknown as { openedTabs: string[] }).openedTabs.length > 0);
      });

      test("opens that tool's page for the PR's worktree", async () => {
        expect(await openedTabs()).toEqual([opened("/review?branch=CHK-2-payment-form")]);
      });

      test("leaves the PR unopened", () => {
        expect(openedOnMac).toEqual([]);
      });
    });

    describe("once the row itself is clicked", () => {
      beforeEach(async () => {
        await ticketView().locator(".ge-pr").click();
        await page.locator("#toast:not([hidden])").filter({ hasText: "#12" }).waitFor();
      });

      test("still opens the PR", () => {
        expect(openedOnMac).toEqual([PR_12]);
      });
    });
  });

  describe("with no worktree here", () => {
    beforeEach(() => openTicket({ work: { ...WORK, worktrees: [] }, linkTools: [REVIEW] }));

    test("has no chip", async () => {
      expect(await prChips().count()).toBe(0);
    });

    test("is still listed", async () => {
      expect(await ticketView().locator(".ge-pr b").allTextContents()).toEqual(["#12"]);
    });
  });

  describe("with its worktree here but no tool for worktrees", () => {
    beforeEach(() => openTicket({ work: WORK, linkTools: [LOGBOOK] }));

    test("has no chip", async () => {
      expect(await prChips().count()).toBe(0);
    });
  });
});
