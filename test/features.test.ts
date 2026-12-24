import { beforeEach, describe, expect, test } from "bun:test";
import { buildFeature, buildFeatures, DEFAULT_STATIONS, lineState, longestChain, moveOf, signalOf, stationOf, waves } from "../src/features";
import type { FeatureCard, FeatureGraph, FeatureTicket, FeatureView, Need, PullRequest, Session, Station, WorkItem, Worktree } from "../src/types";
import fixture from "./fixtures/forty-tickets.json";

const ticket = (key: string, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://t/${key}`, ...over,
});
const done = (key: string) => ticket(key, { status: "Done", statusCategory: "done" });
const link = (blocker: string, blocked: string) => ({ blocker, blocked });
const item = (key: string, over: Partial<WorkItem> = {}): WorkItem => ({
  key, kind: "ticket", title: key, ticket: null, worktrees: [], prs: [], sessions: [], stage: "unknown", ...over,
});
const pr: PullRequest = {
  repo: "o/r", number: 7, title: "PR", url: "https://gh/7", branch: "A-1-x", draft: false, reviewDecision: "REVIEW_REQUIRED",
  ci: "PENDING", updatedAt: "", author: "kim", reviews: [], lastCommitAt: null, requestedReviewers: [],
};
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

    test("gives no wave to the tickets in and after the loop", () => {
      expect(["B", "C", "D"].filter((k) => result.wave.has(k))).toEqual([]);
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
      expect(Object.fromEntries(view.cards.map((c) => [c.key, c.state]))).toEqual({ "A-1": "done", "A-10": "held", "A-2": "in-review", "A-3": "needs-you" });
    });

    test("counts the cards by state", () => {
      expect(view.counts).toEqual({ done: 1, "needs-you": 1, held: 1, "in-review": 1, building: 0, ready: 0, blocked: 0 });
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

    test("treats it as an unfinished outside blocker, holding the ticket", () => {
      expect(view.cards[0]?.state).toBe("held");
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

  describe("when a looped ticket also waits on a ticket outside the loop", () => {
    test("puts it in the last wave with the rest of the loop", () => {
      const graph = { name: "F", tickets: [ticket("A-1"), ticket("A-2"), ticket("A-3")], links: [link("A-1", "A-2"), link("A-2", "A-3"), link("A-3", "A-2")] };
      expect(buildFeature(graph, [], []).cards.map((c) => c.wave)).toEqual([1, 2, 2]);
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

describe("lineState, for holds and stations", () => {
  const outside = new Set(["OUT-1"]);

  describe("for a ticket with a hold and an open PR", () => {
    test("is held", () => {
      expect(lineState(ticket("A-1", { holds: [{ reason: "legal sign-off" }] }), item("A-1", { prs: [pr] }), [], [])).toBe("held");
    });
  });

  describe("for a ticket with a hold and a need", () => {
    test("needs you", () => {
      expect(lineState(ticket("A-1", { holds: [{ reason: "legal sign-off" }] }), undefined, [need("A-1")], [])).toBe("needs-you");
    });
  });

  describe("for an untouched ticket waiting only on outside blockers", () => {
    test("is held", () => {
      expect(lineState(ticket("A-1"), undefined, [], ["OUT-1"], { outside })).toBe("held");
    });
  });

  describe("for an untouched ticket waiting on an outside and an inside blocker", () => {
    test("is blocked", () => {
      expect(lineState(ticket("A-1"), undefined, [], ["OUT-1", "A-0"], { outside })).toBe("blocked");
    });
  });

  describe("for a ticket being built while it waits on an outside blocker", () => {
    test("is building", () => {
      expect(lineState(ticket("A-1"), item("A-1", { worktrees: [worktree] }), [], ["OUT-1"], { outside })).toBe("building");
    });
  });

  describe("for a ticket at a station with no work whosemove can see", () => {
    test("is building", () => {
      expect(lineState(ticket("A-1"), undefined, [], [], { station: { name: "Verify" } })).toBe("building");
    });
  });

  describe("for a ticket at a human gate", () => {
    test("is in review", () => {
      expect(lineState(ticket("A-1"), undefined, [], [], { station: { name: "Approve", gate: true } })).toBe("in-review");
    });
  });

  describe("for a ticket at a human gate with a worktree", () => {
    test("is in review", () => {
      expect(lineState(ticket("A-1"), item("A-1", { worktrees: [worktree] }), [], [], { station: { name: "Approve", gate: true } })).toBe("in-review");
    });
  });

  describe("for a ticket whose only PR is a draft", () => {
    test("is building", () => {
      expect(lineState(ticket("A-1"), item("A-1", { prs: [{ ...pr, draft: true }] }), [], [])).toBe("building");
    });
  });
});

describe("signalOf", () => {
  const withPr = (over: Partial<PullRequest>) => item("A-1", { prs: [{ ...pr, ...over }] });

  describe("for an approved PR", () => {
    test("is approved", () => {
      expect(signalOf(withPr({ reviewDecision: "APPROVED", ci: "SUCCESS" }))).toBe("approved");
    });
  });

  describe("for a green PR waiting on review", () => {
    test("is review", () => {
      expect(signalOf(withPr({ reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", draft: false }))).toBe("review");
    });
  });

  describe("for a green draft PR", () => {
    test("is still being built", () => {
      expect(signalOf(withPr({ ci: "SUCCESS", draft: true }))).toBe("worktree");
    });
  });

  describe("for one approved PR and one with changes asked for", () => {
    test("is pr, as the board's stage reads them", () => {
      expect(signalOf(item("A-1", { prs: [{ ...pr, reviewDecision: "APPROVED" }, { ...pr, number: 8, reviewDecision: "CHANGES_REQUESTED" }] }))).toBe("pr");
    });
  });

  describe("for a failing PR", () => {
    test("is pr", () => {
      expect(signalOf(withPr({ ci: "FAILURE" }))).toBe("pr");
    });
  });

  describe("for a worktree and no PR", () => {
    test("is worktree", () => {
      expect(signalOf(item("A-1", { worktrees: [worktree] }))).toBe("worktree");
    });
  });

  describe("for an agent and no PR", () => {
    test("is worktree", () => {
      expect(signalOf(item("A-1", { sessions: [session()] }))).toBe("worktree");
    });
  });

  describe("for no work", () => {
    test("is nothing", () => {
      expect(signalOf(item("A-1"))).toBeUndefined();
    });
  });
});

describe("stationOf", () => {
  const eight: Station[] = [
    { name: "Build", signals: ["worktree"] },
    { name: "Settle", signals: ["pr"] },
    { name: "Verify" },
    { name: "Approve", gate: true, signals: ["review"] },
    { name: "Merge", signals: ["approved"] },
  ];

  describe("for a station its source names that the feature lists", () => {
    test("is that station", () => {
      expect(stationOf(ticket("A-1", { station: "Verify" }), item("A-1", { worktrees: [worktree] }), eight)?.name).toBe("Verify");
    });
  });

  describe("for a station its source names that the feature doesn't list", () => {
    test("falls back to the one its work's signal puts it in", () => {
      expect(stationOf(ticket("A-1", { station: "Nowhere" }), item("A-1", { worktrees: [worktree] }), eight)?.name).toBe("Build");
    });
  });

  describe("for a green PR waiting on review", () => {
    test("is the station with that signal", () => {
      expect(stationOf(ticket("A-1"), item("A-1", { prs: [{ ...pr, ci: "SUCCESS", draft: false }] }), eight)?.name).toBe("Approve");
    });
  });

  describe("for a done ticket", () => {
    test("is no station", () => {
      expect(stationOf(done("A-1"), item("A-1", { worktrees: [worktree] }), eight)).toBeUndefined();
    });
  });

  describe("for a signal no station takes", () => {
    test("is no station", () => {
      expect(stationOf(ticket("A-1"), item("A-1", { worktrees: [worktree] }), [{ name: "Verify" }])).toBeUndefined();
    });
  });

  describe("for the default stations", () => {
    test("puts any open PR in Review", () => {
      expect(stationOf(ticket("A-1"), item("A-1", { prs: [pr] }), DEFAULT_STATIONS)?.name).toBe("Review");
    });
  });
});

describe("moveOf", () => {
  const card = (over: Partial<FeatureCard>) => ({ state: "ready", waitingOn: [], prs: [], sessions: [], ...over }) as FeatureCard;

  describe("for a done ticket", () => {
    test("is nobody's", () => {
      expect(moveOf(card({ state: "done" }), [])).toBeUndefined();
    });
  });

  describe("for a ticket that needs you", () => {
    test("is yours, for the need's detail", () => {
      expect(moveOf(card({ state: "needs-you" }), [{ ...need("A-1"), summary: "Payment sheet", detail: "CI is red" }])).toEqual({ who: "you", why: "CI is red" });
    });
  });

  describe("for a ticket with a hold", () => {
    test("is its owner's, for the hold's reason", () => {
      expect(moveOf(card({ state: "held", owner: "Sam", holds: [{ reason: "legal sign-off" }] }), [])).toEqual({ who: "person", name: "Sam", why: "legal sign-off" });
    });
  });

  describe("for a ticket held by an outside blocker", () => {
    test("is outside the feature", () => {
      expect(moveOf(card({ state: "held", waitingOn: ["OUT-1"] }), [])).toEqual({ who: "outside", why: "waits on OUT-1" });
    });
  });

  describe("for a ticket at a human gate", () => {
    test("is its owner's", () => {
      expect(moveOf(card({ state: "in-review", owner: "Sam" }), [], { name: "Approve", gate: true })).toEqual({ who: "person", name: "Sam", why: "Approve is a human gate" });
    });
  });

  describe("for a ticket with a PR in review", () => {
    test("is the reviewers'", () => {
      expect(moveOf(card({ state: "in-review", prs: [pr] }), [])).toEqual({ who: "reviewers", why: "PR #7 is in review" });
    });
  });

  describe("for a ticket whose PR is approved", () => {
    test("is its owner's, to merge", () => {
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs: [{ ...pr, reviewDecision: "APPROVED" }] }), [])).toEqual({ who: "person", name: "Sam", why: "PR #7 is approved, ready to merge" });
    });
  });

  describe("for a ticket whose PR has changes asked for", () => {
    test("is its owner's", () => {
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs: [{ ...pr, reviewDecision: "CHANGES_REQUESTED" }] }), [])).toEqual({ who: "person", name: "Sam", why: "changes asked for on PR #7" });
    });
  });

  describe("for a ticket being built on a draft PR", () => {
    test("is its owner's, for the draft", () => {
      expect(moveOf(card({ state: "building", owner: "Sam", prs: [{ ...pr, draft: true }] }), [])).toEqual({ who: "person", name: "Sam", why: "PR #7 is a draft" });
    });
  });

  describe("for a ticket whose PR's CI is failing", () => {
    test("is its owner's, for the failing CI", () => {
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs: [{ ...pr, ci: "FAILURE" }] }), [])).toEqual({ who: "person", name: "Sam", why: "CI is failing on PR #7" });
    });
  });

  describe("for a ticket with no owner whose PR has changes asked for", () => {
    test("is the PR author's", () => {
      expect(moveOf(card({ state: "in-review", prs: [{ ...pr, reviewDecision: "CHANGES_REQUESTED" }] }), [])?.name).toBe("kim");
    });
  });

  describe("for a ticket with one approved PR and one with changes asked for", () => {
    test("is for the changes asked for", () => {
      const prs = [{ ...pr, reviewDecision: "APPROVED" as const }, { ...pr, number: 8, reviewDecision: "CHANGES_REQUESTED" as const }];
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs }), [])?.why).toBe("changes asked for on PR #8");
    });
  });

  describe("for a ticket with an approved PR and a draft", () => {
    test("is the draft's, to finish", () => {
      const prs = [{ ...pr, reviewDecision: "APPROVED" as const }, { ...pr, number: 8, draft: true }];
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs }), [])).toEqual({ who: "person", name: "Sam", why: "PR #8 is a draft" });
    });
  });

  describe("for a ticket with an approved PR listed before one in review", () => {
    test("is the reviewers', for the one in review", () => {
      const prs = [{ ...pr, reviewDecision: "APPROVED" as const }, { ...pr, number: 8 }];
      expect(moveOf(card({ state: "in-review", prs }), [])).toEqual({ who: "reviewers", why: "PR #8 is in review" });
    });
  });

  describe("for a ticket whose PRs are all approved", () => {
    test("is its owner's, to merge them all", () => {
      const prs = [{ ...pr, reviewDecision: "APPROVED" as const }, { ...pr, number: 8, reviewDecision: "APPROVED" as const }];
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs }), [])?.why).toBe("all 2 PRs are approved, ready to merge");
    });
  });

  describe("for a ticket whose PR's CI errored", () => {
    test("is its owner's, for the failing CI", () => {
      expect(moveOf(card({ state: "in-review", owner: "Sam", prs: [{ ...pr, ci: "ERROR" }] }), [])?.why).toBe("CI is failing on PR #7");
    });
  });

  describe("for a ticket with no owner whose PR's CI is failing", () => {
    test("is the PR author's", () => {
      expect(moveOf(card({ state: "in-review", prs: [{ ...pr, ci: "FAILURE" }] }), [])?.name).toBe("kim");
    });
  });

  describe("for a ticket with a need that has no detail", () => {
    test("is yours, naming the kind of need", () => {
      expect(moveOf(card({ state: "needs-you" }), [need("A-1")])?.why).toBe("CI is failing");
    });
  });

  describe("for a ticket with several needs", () => {
    test("is yours, for the most urgent need's reason", () => {
      const needs = [{ ...need("A-1"), priority: 3, detail: "a comment to answer" }, { ...need("A-1"), priority: 1, detail: "CI is red" }];
      expect(moveOf(card({ state: "needs-you" }), needs)?.why).toBe("CI is red");
    });
  });

  describe("for a ticket an agent is building", () => {
    test("is the agent's", () => {
      expect(moveOf(card({ state: "building", sessions: [session()] }), [], { name: "Build" })).toEqual({ who: "agent", why: "at Build" });
    });
  });

  describe("for a ready ticket", () => {
    test("is the factory's", () => {
      expect(moveOf(card({ state: "ready" }), [])?.who).toBe("factory");
    });
  });

  describe("for a blocked ticket", () => {
    test("is upstream, counting what it waits on", () => {
      expect(moveOf(card({ state: "blocked", waitingOn: ["A-1", "A-2"] }), [])).toEqual({ who: "upstream", why: "waits on 2 tickets" });
    });
  });
});

describe("buildFeature, for factory mode", () => {
  describe("for a feature with sizes", () => {
    let view: FeatureView;
    beforeEach(() => {
      const graph: FeatureGraph = {
        name: "F",
        tickets: [ticket("A-1", { size: 1 }), ticket("A-2", { size: 1 }), ticket("A-3", { size: 1 }), ticket("B-1", { size: 8 }), ticket("B-2", { size: 3 })],
        links: [link("A-1", "A-2"), link("A-2", "A-3"), link("B-1", "B-2")],
      };
      view = buildFeature(graph, [], []);
    });

    test("keeps the longest chain by tickets as the critical path", () => {
      expect(view.criticalPath).toEqual(["A-1", "A-2", "A-3"]);
    });

    test("finds the heaviest chain by size", () => {
      expect(view.heaviestPath).toEqual(["B-1", "B-2"]);
    });
  });

  describe("for a feature with no sizes", () => {
    test("has no heaviest path", () => {
      expect(buildFeature({ name: "F", tickets: [ticket("A-1")], links: [] }, [], []).heaviestPath).toEqual([]);
    });
  });

  describe("for a chain with a done ticket downstream", () => {
    let view: FeatureView;
    beforeEach(() => {
      const graph: FeatureGraph = { name: "F", tickets: [ticket("A-1"), ticket("A-2"), ticket("A-3"), done("A-4")], links: [link("A-1", "A-2"), link("A-2", "A-3"), link("A-1", "A-4")] };
      view = buildFeature(graph, [], []);
    });

    test("counts what each ticket frees, however far downstream, leaving out done tickets", () => {
      expect(Object.fromEntries(view.cards.map((c) => [c.key, c.frees]))).toEqual({ "A-1": 2, "A-2": 1, "A-3": 0, "A-4": 0 });
    });

    test("gives every unfinished ticket a move", () => {
      expect(view.cards.filter((c) => c.move).map((c) => c.key)).toEqual(["A-1", "A-2", "A-3"]);
    });
  });

  describe("for a ticket whose work puts it at a station", () => {
    test("puts the card there", () => {
      const view = buildFeature({ name: "F", tickets: [ticket("A-1")], links: [] }, [item("A-1", { worktrees: [worktree] })], []);
      expect(view.cards[0]?.station).toBe("Build");
    });
  });

  describe("for a ticket whose only PR is a draft", () => {
    test("puts the card at Build", () => {
      const view = buildFeature({ name: "F", tickets: [ticket("A-1")], links: [] }, [item("A-1", { prs: [{ ...pr, draft: true }] })], []);
      expect(view.cards[0]?.station).toBe("Build");
    });
  });

  describe("when the source gives an outside ticket twice", () => {
    test("warns about it", () => {
      const graph: FeatureGraph = { name: "F", tickets: [{ ...ticket("X-1"), outside: true }, { ...ticket("X-1"), outside: true }, ticket("B-1")], links: [link("X-1", "B-1")] };
      expect(buildFeature(graph, [], []).warnings).toContain("The source gave these tickets more than once, so only the first of each is used: X-1");
    });
  });

  describe("when the source gives a key as both its own and outside", () => {
    let view: FeatureView;
    beforeEach(() => {
      const graph: FeatureGraph = { name: "F", tickets: [{ ...done("X-1"), outside: true }, ticket("X-1"), ticket("B-1")], links: [link("X-1", "B-1")] };
      view = buildFeature(graph, [], []);
    });

    test("lays out the feature's own ticket, so what it blocks waits on it", () => {
      expect(view.cards.find((c) => c.key === "B-1")?.waitingOn).toEqual(["X-1"]);
    });

    test("warns about it", () => {
      expect(view.warnings).toEqual(["The source gave these tickets as both the feature's own and outside it, so they are laid out as its own: X-1"]);
    });
  });

  describe("for a done ticket its source says is at a station", () => {
    test("puts the card at none", () => {
      const view = buildFeature({ name: "F", tickets: [{ ...done("A-1"), station: "Build" }], links: [] }, [], []);
      expect(view.cards[0]?.station).toBeUndefined();
    });
  });

  describe("for a done ticket upstream of unfinished ones", () => {
    test("frees none", () => {
      const view = buildFeature({ name: "F", tickets: [done("A-1"), ticket("A-2")], links: [link("A-1", "A-2")] }, [], []);
      expect(view.cards[0]?.frees).toBe(0);
    });
  });

  describe("for a feature where only done tickets have sizes", () => {
    test("has no heaviest path", () => {
      const view = buildFeature({ name: "F", tickets: [{ ...done("A-1"), size: 5 }, ticket("A-2")], links: [link("A-1", "A-2")] }, [], []);
      expect(view.heaviestPath).toEqual([]);
    });
  });

  describe("when the source gives a ticket twice", () => {
    let view: FeatureView;
    beforeEach(() => {
      view = buildFeature({ name: "F", tickets: [ticket("A-1"), ticket("A-1", { title: "again" })], links: [] }, [], []);
    });

    test("lays out the first one only", () => {
      expect(view.cards.map((c) => c.title)).toEqual(["Ticket A-1"]);
    });

    test("warns about it", () => {
      expect(view.warnings).toEqual(["The source gave these tickets more than once, so only the first of each is used: A-1"]);
    });
  });

  describe("for a feature with its own stations", () => {
    const stations: Station[] = [{ name: "Build", signals: ["worktree"] }, { name: "Verify" }];

    test("lists them in the view", () => {
      expect(buildFeature({ name: "F", tickets: [], links: [] }, [], [], stations).stations).toEqual(stations);
    });

    test("warns about a ticket at a station it doesn't list", () => {
      const view = buildFeature({ name: "F", tickets: [ticket("A-1", { station: "Deploy" })], links: [] }, [], [], stations);
      expect(view.warnings).toEqual(["A-1 says it's at Deploy, which isn't one of this feature's stations"]);
    });

    test("puts a ticket at a station it doesn't list at none", () => {
      const view = buildFeature({ name: "F", tickets: [ticket("A-1", { station: "Deploy" })], links: [] }, [], [], stations);
      expect(view.cards[0]?.station).toBeUndefined();
    });
  });
});

describe("buildFeatures", () => {
  let views: FeatureView[];
  beforeEach(() => {
    const verify: Station[] = [{ name: "Verify" }];
    const graphs: FeatureGraph[] = [
      { name: "Checkout v2", tickets: [ticket("CHK-1", { station: "Verify" })], links: [] },
      { name: "Search revamp", tickets: [ticket("SRCH-1")], links: [] },
    ];
    views = buildFeatures(graphs, [], [], (name) => (name === "Checkout v2" ? verify : undefined));
  });

  test("lays out every factory, in order", () => {
    expect(views.map((v) => v.name)).toEqual(["Checkout v2", "Search revamp"]);
  });

  test("gives a factory that lists stations its own", () => {
    expect(views[0]?.stations.map((s) => s.name)).toEqual(["Verify"]);
  });

  test("places a ticket at one of its factory's own stations", () => {
    expect(views[0]?.cards[0]?.station).toBe("Verify");
  });

  test("gives a factory that lists none the default stations", () => {
    expect(views[1]?.stations).toEqual(DEFAULT_STATIONS);
  });
});
