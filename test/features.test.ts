import { beforeEach, describe, expect, test } from "bun:test";
import { buildFeature, lineState, longestChain, waves } from "../src/features";
import type { FeatureGraph, FeatureTicket, FeatureView, Need, PullRequest, Session, WorkItem, Worktree } from "../src/types";
import fixture from "./fixtures/forty-tickets.json";

const ticket = (key: string, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://t/${key}`, ...over,
});
const done = (key: string) => ticket(key, { status: "Done", statusCategory: "done" });
const link = (blocker: string, blocked: string) => ({ blocker, blocked });
const item = (key: string, over: Partial<WorkItem> = {}): WorkItem => ({
  key, kind: "ticket", title: key, ticket: null, worktrees: [], prs: [], sessions: [], stage: "unknown", ...over,
});
const pr = { repo: "o/r", number: 7, title: "PR", url: "https://gh/7", branch: "A-1-x" } as PullRequest;
const worktree = { repo: "r", path: "/w", branch: "A-1-x", lastCommitAt: null } as Worktree;
const session = (over: Partial<Session> = {}) => ({ workspaceRef: "w", title: "agent", cwd: "/w", waiting: false, source: "hook", ...over }) as Session;
const need = (itemKey: string) => ({ kind: "ci", priority: 1, itemKey, summary: "", detail: "", links: {}, target: { type: "url", url: "" } }) as Need;

describe("waves", () => {
  describe("for a chain", () => {
    test("puts each ticket one wave after its blocker", () => {
      const { wave } = waves(["A", "B", "C"], [link("A", "B"), link("B", "C")]);
      expect([wave.get("A"), wave.get("B"), wave.get("C")]).toEqual([1, 2, 3]);
    });
  });

  describe("for a ticket with blockers in different waves", () => {
    test("puts it after the latest one", () => {
      const { wave } = waves(["A", "B", "C"], [link("A", "B"), link("A", "C"), link("B", "C")]);
      expect(wave.get("C")).toBe(3);
    });
  });

  describe("for a blocker that isn't one of the keys", () => {
    test("leaves the ticket it blocks in wave 1", () => {
      const { wave } = waves(["B"], [link("OUT", "B")]);
      expect(wave.get("B")).toBe(1);
    });
  });

  describe("for a loop of links", () => {
    let result: ReturnType<typeof waves>;
    beforeEach(() => {
      result = waves(["A", "B", "C", "D"], [link("A", "B"), link("B", "C"), link("C", "B"), link("C", "D")]);
    });

    test("lists the tickets in the loop and after it as cyclic", () => {
      expect(result.cyclic).toEqual(["B", "C", "D"]);
    });

    test("still gives the tickets before the loop a wave", () => {
      expect(result.wave.get("A")).toBe(1);
    });
  });

  describe("for the forty-ticket plan", () => {
    test("gives every ticket the wave the plan drew it in", () => {
      const keys = fixture.graph.tickets.map((t) => t.key);
      const { wave } = waves(keys, fixture.graph.links);
      const drawn = Object.fromEntries(Object.entries(fixture.waves).flatMap(([n, ks]) => ks.map((k) => [k, Number(n)])));
      expect(Object.fromEntries(keys.map((k) => [k, wave.get(k)]))).toEqual(drawn);
    });
  });
});

describe("longestChain", () => {
  describe("with two chains", () => {
    test("returns the longer one, blocker first", () => {
      const links = [link("A", "B"), link("B", "C"), link("X", "C"), link("D", "E")];
      expect(longestChain(["A", "D", "X", "B", "E", "C"], links, () => true)).toEqual(["A", "B", "C"]);
    });
  });

  describe("when a ticket is left out", () => {
    test("breaks the chain there", () => {
      expect(longestChain(["A", "B", "C"], [link("A", "B"), link("B", "C")], (k) => k !== "A")).toEqual(["B", "C"]);
    });
  });

  describe("with nothing included", () => {
    test("returns an empty chain", () => {
      expect(longestChain(["A"], [], () => false)).toEqual([]);
    });
  });
});

describe("lineState", () => {
  describe("for a ticket done in the tracker", () => {
    test("is done, whatever work is still open", () => {
      expect(lineState(done("A"), item("A", { prs: [pr] }), [need("A")], [])).toBe("done");
    });
  });

  describe("for a ticket with a need", () => {
    test("needs you", () => {
      expect(lineState(ticket("A"), item("A", { prs: [pr] }), [need("A")], [])).toBe("needs-you");
    });
  });

  describe("for a ticket whose agent is waiting", () => {
    test("needs you", () => {
      expect(lineState(ticket("A"), item("A", { sessions: [session({ waiting: true })] }), [], [])).toBe("needs-you");
    });
  });

  describe("for a ticket with an open PR", () => {
    test("is in review", () => {
      expect(lineState(ticket("A"), item("A", { prs: [pr], worktrees: [worktree] }), [], [])).toBe("in-review");
    });
  });

  describe("for a ticket with a worktree and no PR", () => {
    test("is building", () => {
      expect(lineState(ticket("A"), item("A", { worktrees: [worktree] }), [], [])).toBe("building");
    });
  });

  describe("for a ticket with only an agent working on it", () => {
    test("is building", () => {
      expect(lineState(ticket("A"), item("A", { sessions: [session()] }), [], [])).toBe("building");
    });
  });

  describe("for a ticket being built while a blocker is unfinished", () => {
    test("is building", () => {
      expect(lineState(ticket("A"), item("A", { worktrees: [worktree] }), [], ["B"])).toBe("building");
    });
  });

  describe("for an untouched ticket with nothing left to wait on", () => {
    test("is ready", () => {
      expect(lineState(ticket("A"), undefined, [], [])).toBe("ready");
    });
  });

  describe("for an untouched ticket with an unfinished blocker", () => {
    test("is blocked", () => {
      expect(lineState(ticket("A"), undefined, [], ["B"])).toBe("blocked");
    });
  });
});

describe("buildFeature", () => {
  describe("for a small feature", () => {
    let view: FeatureView;
    beforeEach(() => {
      const graph: FeatureGraph = {
        name: "Push",
        tickets: [ticket("A-3"), done("A-1"), ticket("A-2"), ticket("A-10"), ticket("OUT-1", { outside: true })],
        links: [link("A-1", "A-2"), link("A-2", "A-3"), link("A-1", "A-2"), link("OUT-1", "A-10"), link("A-3", "OUT-9")],
      };
      view = buildFeature(graph, [item("A-2", { prs: [pr] }), item("ZZ-1", { prs: [pr] })], [need("A-3")]);
    });

    test("keeps the feature's name", () => {
      expect(view.name).toBe("Push");
    });

    test("orders the cards by wave, then by key number", () => {
      expect(view.cards.map((c) => c.key)).toEqual(["A-1", "A-10", "A-2", "A-3"]);
    });

    test("lists each ticket's blockers once", () => {
      expect(view.cards.find((c) => c.key === "A-2")?.blockedBy).toEqual(["A-1"]);
    });

    test("lists what each ticket blocks inside the feature", () => {
      expect(view.cards.find((c) => c.key === "A-3")?.blocks).toEqual([]);
    });

    test("waits only on blockers that aren't done", () => {
      expect(view.cards.find((c) => c.key === "A-2")?.waitingOn).toEqual([]);
    });

    test("waits on an unfinished outside blocker", () => {
      expect(view.cards.find((c) => c.key === "A-10")?.waitingOn).toEqual(["OUT-1"]);
    });

    test("joins a ticket to its work item's PRs", () => {
      expect(view.cards.find((c) => c.key === "A-2")?.prs).toEqual([pr]);
    });

    test("takes each ticket's state from its work", () => {
      expect(Object.fromEntries(view.cards.map((c) => [c.key, c.state]))).toEqual({ "A-1": "done", "A-10": "blocked", "A-2": "in-review", "A-3": "needs-you" });
    });

    test("counts the cards by state", () => {
      expect(view.counts).toEqual({ done: 1, "needs-you": 1, "in-review": 1, building: 0, ready: 0, blocked: 1 });
    });

    test("lists the outside blockers", () => {
      expect(view.outside.map((t) => t.key)).toEqual(["OUT-1"]);
    });

    test("leaves out links to tickets outside the feature that it blocks", () => {
      expect(view.cards.flatMap((c) => c.blocks)).not.toContain("OUT-9");
    });

    test("marks the longest unfinished chain as critical", () => {
      expect(view.criticalPath).toEqual(["A-2", "A-3"]);
    });

    test("flags the critical cards", () => {
      expect(view.cards.filter((c) => c.critical).map((c) => c.key)).toEqual(["A-2", "A-3"]);
    });

    test("warns about the outside blocker holding a ticket up", () => {
      expect(view.warnings).toEqual(["OUT-1, outside the feature, isn't done and holds up A-10"]);
    });
  });

  describe("when a link names a ticket the source didn't give", () => {
    let view: FeatureView;
    beforeEach(() => {
      view = buildFeature({ name: "F", tickets: [ticket("A-1")], links: [link("GHOST-1", "A-1")] }, [], []);
    });

    test("warns about the missing ticket", () => {
      expect(view.warnings[0]).toBe("GHOST-1 blocks A-1, but the source gave no ticket for GHOST-1");
    });

    test("treats it as an unfinished outside blocker", () => {
      expect(view.cards[0]?.state).toBe("blocked");
    });
  });

  describe("when the links loop", () => {
    let view: FeatureView;
    beforeEach(() => {
      const graph = { name: "F", tickets: [ticket("A-1"), ticket("A-2"), ticket("A-3")], links: [link("A-2", "A-3"), link("A-3", "A-2")] };
      view = buildFeature(graph, [], []);
    });

    test("warns about the loop", () => {
      expect(view.warnings).toEqual(["These tickets are in a loop of links, or wait on one, so they are put in a last wave: A-2, A-3"]);
    });

    test("puts the looped tickets in a last wave", () => {
      expect(view.cards.map((c) => c.wave)).toEqual([1, 2, 2]);
    });

    test("leaves them off the critical path", () => {
      expect(view.criticalPath).toEqual(["A-1"]);
    });
  });

  describe("for a ticket linked to itself", () => {
    test("ignores the link", () => {
      expect(buildFeature({ name: "F", tickets: [ticket("A-1")], links: [link("A-1", "A-1")] }, [], []).cards[0]?.state).toBe("ready");
    });
  });

  describe("when every ticket is done", () => {
    test("has no critical path", () => {
      expect(buildFeature({ name: "F", tickets: [done("A-1"), done("A-2")], links: [link("A-1", "A-2")] }, [], []).criticalPath).toEqual([]);
    });
  });

  describe("for the forty-ticket plan with nothing started", () => {
    let view: FeatureView;
    beforeEach(() => {
      view = buildFeature(fixture.graph, [], []);
    });

    test("makes the ten first-wave tickets ready", () => {
      expect(view.counts.ready).toBe(10);
    });

    test("finds a seven-ticket critical path", () => {
      expect(view.criticalPath).toHaveLength(7);
    });

    test("has no warnings", () => {
      expect(view.warnings).toEqual([]);
    });
  });
});
