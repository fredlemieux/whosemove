// An agent paused on a usage or rate limit, in the factory: on its ticket's card, and on its row in the ticket's view.
// The factory is the neutral one in gods-eye.harness.ts. Run with `bun run test:ui`.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Session } from "../../src/types";
import { CHECKOUT_HASH, node, open, page, pr } from "./gods-eye.harness";

/** CHK-2's agent, stopped on a usage limit that resets at ten. */
const PAUSED: Session = {
  workspaceRef: "WS-1", title: "Payment form", cwd: "/w/CHK-2-payment-form", waiting: false, source: "hook", itemKey: "CHK-2",
  state: "paused", resets: "22:00",
};
const work = (agent: Session) => ({ prs: [pr(12, "CHK-2-payment-form")], sessions: [agent] });

const agentRow = () => page.locator(".ge-ticket .ge-agent");
const cardLines = () => node("CHK-2").locator(".ge-extra span");

describe("A paused agent's ticket card", () => {
  describe("with a reset time", () => {
    beforeEach(() => open({ work: work(PAUSED) }));

    test("says its agent is paused until the reset", async () => {
      expect(await cardLines().nth(2).textContent()).toBe("PR #12 CI green · agent paused · usage limit, resets 22:00");
    });

    test("doesn't make the ticket your move", async () => {
      expect(await node("CHK-2").getAttribute("class")).not.toContain("s-needs-you");
    });
  });
});

describe("A paused agent's row in its ticket's view", () => {
  describe("with a reset time", () => {
    beforeEach(async () => {
      await open({ hash: `${CHECKOUT_HASH}&ticket=CHK-2`, work: work(PAUSED) });
      await agentRow().waitFor();
    });

    test("says it is paused until the reset", async () => {
      expect(await agentRow().locator("em").textContent()).toBe("paused · usage limit, resets 22:00");
    });

    test("is coloured paused, not waiting or at work", async () => {
      expect(await agentRow().getAttribute("class")).toBe("ge-row ge-agent s-paused");
    });
  });

  describe("with no reset time", () => {
    beforeEach(async () => {
      await open({ hash: `${CHECKOUT_HASH}&ticket=CHK-2`, work: work({ ...PAUSED, resets: undefined }) });
      await agentRow().waitFor();
    });

    test("says only that it is paused on a usage limit", async () => {
      expect(await agentRow().locator("em").textContent()).toBe("paused · usage limit");
    });
  });
});
