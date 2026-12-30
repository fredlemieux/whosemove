// A ticket's view lists the agent sessions that worked on it before, finished or not, and opens each in any running
// tool with a page for an agent, or else copies the command that resumes it. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import type { PastSession } from "../../src/adapters/types";
import type { Session } from "../../src/types";
import { CHECKOUT_HASH, type LinkTool, open, openedTabs, page, TOOL_URL } from "./gods-eye.harness";

const TICKET_HASH = `${CHECKOUT_HASH}&ticket=CHK-2`;
const VIEWER: LinkTool = { id: "viewer", name: "Viewer", links: { agent: "/#/{project}/{sessionId}/timeline" } };
const TRACE: LinkTool = { id: "trace", name: "Trace", links: { agent: "/trace/{sessionId}" } };
const NEEDS_CWD: LinkTool = { id: "cwd-only", name: "Folders", links: { agent: "/#/{cwd}/{sessionId}" } };

const past = (id: string, over: Partial<PastSession>): PastSession => ({
  sessionId: id, source: "claude-transcripts", project: "-w-old", branches: [], prs: [], startedAt: "2026-11-29T12:00:00.000Z", endedAt: "2026-11-29T13:20:00.000Z", ...over,
});
/** One session built CHK-2 on its branch; a later one orchestrated its PR #12 among two others. */
const BUILT = past("past-built", { branches: ["CHK-2-payment-form"], project: "-w-chk-2" });
const ORCHESTRATED = past("past-orch", {
  branches: ["fred/havana"], startedAt: "2026-11-30T12:00:00.000Z", endedAt: "2026-11-30T12:40:00.000Z",
  prs: [{ repo: "acme/app", number: 12 }, { repo: "acme/app", number: 20 }, { repo: "acme/app", number: 21 }],
});
const HISTORY = [BUILT, ORCHESTRATED];

const ticketView = () => page.locator(".ge-ticket");
const rows = () => ticketView().locator(".ge-past");
const roles = () => rows().locator("b").allTextContents();
const chips = () => ticketView().locator(".ge-linked:has(.ge-past) .row-chip");
const opened = (path: string) => `${TOOL_URL}${path}`;
async function openTicket(options: Parameters<typeof open>[0]) {
  await open({ hash: TICKET_HASH, ...options });
  await ticketView().waitFor();
}

describe("A ticket's past sessions", () => {
  describe("with a tool that has a page for an agent", () => {
    beforeEach(() => openTicket({ history: HISTORY, linkTools: [VIEWER, TRACE] }));

    test("are listed under Sessions", async () => {
      expect(await ticketView().locator(".ge-work .ge-eye").allTextContents()).toEqual(["PRs and agents", "Sessions"]);
    });

    test("are listed newest first, by what each did", async () => {
      expect(await roles()).toEqual(["Orchestrated", "Built it"]);
    });

    test("say how many other PRs an orchestrating session had", async () => {
      expect(await rows().first().locator("span").textContent()).toBe("also 2 other PRs");
    });

    test("say how long each ran", async () => {
      expect(await rows().locator("em").allTextContents()).toEqual([expect.stringMatching(/ · 40 min$/), expect.stringMatching(/ · 1 h 20 min$/)]);
    });

    test("say when each started", async () => {
      expect(await rows().last().locator("em").textContent()).toMatch(/^29 Nov \d\d:\d\d · /);
    });

    test("have a chip for each tool on every row", async () => {
      expect(await chips().allTextContents()).toEqual(["Viewer ↗", "Trace ↗", "Viewer ↗", "Trace ↗"]);
    });

    test("offer no resume command", async () => {
      expect(await ticketView().locator("[data-resume]").count()).toBe(0);
    });

    describe("once a chip is clicked", () => {
      beforeEach(async () => {
        await chips().filter({ hasText: "Viewer" }).last().click();
        await page.waitForFunction(() => (window as unknown as { openedTabs: string[] }).openedTabs.length > 0);
      });

      test("opens that tool's page for the session, in the folder its transcript is in", async () => {
        expect(await openedTabs()).toEqual([opened("/#/-w-chk-2/past-built/timeline")]);
      });
    });
  });

  describe("with no tool that has a page for an agent", () => {
    beforeEach(() => openTicket({ history: HISTORY }));

    test("offer to copy the resume command on every row", async () => {
      expect(await chips().allTextContents()).toEqual(["Copy resume", "Copy resume"]);
    });

    test("name the command the button copies", async () => {
      expect(await chips().first().getAttribute("aria-label")).toBe("Copy claude --resume past-orch");
    });

    describe("once Copy resume is clicked", () => {
      beforeEach(async () => {
        await page.evaluate(() => {
          const w = window as unknown as { copied?: string };
          Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void (w.copied = t) } });
        });
        await chips().last().click();
        await page.locator("#toast:not([hidden])").waitFor();
      });

      test("copies the command that resumes that session", async () => {
        expect(await page.evaluate(() => (window as unknown as { copied?: string }).copied)).toBe("claude --resume past-built");
      });

      test("says it copied it", async () => {
        expect(await page.locator("#toast").textContent()).toBe("Copied: claude --resume past-built");
      });
    });
  });

  describe("with a tool for agents that isn't running", () => {
    beforeEach(() => openTicket({ history: HISTORY, linkTools: [{ ...VIEWER, up: false }] }));

    test("offer to copy the resume command instead", async () => {
      expect(await chips().allTextContents()).toEqual(["Copy resume", "Copy resume"]);
    });
  });

  describe("with only a tool whose agent page needs the session's folder", () => {
    beforeEach(() => openTicket({ history: HISTORY, linkTools: [NEEDS_CWD] }));

    test("offer to copy the resume command, since that tool can't find a past session", async () => {
      expect(await chips().allTextContents()).toEqual(["Copy resume", "Copy resume"]);
    });
  });

  describe("when one of them is still live on the ticket", () => {
    const live: Session = { workspaceRef: "WS-1", title: "Payment form", cwd: "/w/CHK-2-payment-form", waiting: false, source: "hook", itemKey: "CHK-2", hookSessionId: "past-built" };
    beforeEach(() => openTicket({ history: HISTORY, work: { sessions: [live] } }));

    test("list it only as a live agent", async () => {
      expect(await roles()).toEqual(["Orchestrated"]);
    });
  });

  describe("on a ticket with no live agent", () => {
    beforeEach(() => openTicket({ history: HISTORY, work: { sessions: [] } }));

    test("leave out the line that says no agent is on it", async () => {
      expect(await ticketView().locator(".ge-work .ge-none").allTextContents()).toEqual([]);
    });
  });

  describe("when there are none", () => {
    beforeEach(() => openTicket({ work: { sessions: [] } }));

    test("leave out the Sessions list", async () => {
      expect(await ticketView().locator(".ge-work .ge-eye").allTextContents()).toEqual(["PRs and agents"]);
    });

    test("still say no agent is on it", async () => {
      expect(await ticketView().locator(".ge-work .ge-none").allTextContents()).toEqual(["No agent on it."]);
    });
  });
});
