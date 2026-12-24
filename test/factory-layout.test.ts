// The god's-eye layout is a plain module the page loads as it is; these lay out views the real engine built.
import { beforeEach, describe, expect, test } from "bun:test";
import { buildFeature } from "../src/features";
import type { FeatureGraph, FeatureTicket, FeatureView } from "../src/types";
import { CARD_SIZES, frame, groupsOf, type Laid, layout, walk } from "../web/factory-layout.js";

const ticket = (key: string, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://tracker.test/browse/${key}`, ...over,
});
const done = { status: "Done", statusCategory: "done" };
const link = (blocker: string, blocked: string) => ({ blocker, blocked });

/**
 * Two groups over four waves. CHK-1 is done; CHK-2 → CHK-3 → CHK-6 is the critical path; CHK-4 waits on PAY-1,
 * outside and open; CHK-5 waits on PAY-2, outside and done; CHK-7 → CHK-8 is the heavier chain by points; CHK-9
 * links to nothing; and CHK-1 → CHK-6 is a link that spans the waves between.
 */
const GRAPH: FeatureGraph = {
  name: "Checkout v2",
  tickets: [
    ticket("CHK-1", { group: "Payments", ...done }), ticket("CHK-2", { group: "Payments", size: 1 }), ticket("CHK-3", { group: "Payments", size: 1 }),
    ticket("CHK-6", { group: "Payments", size: 1 }), ticket("CHK-4", { group: "Payments" }), ticket("CHK-5", { group: "Receipts" }),
    ticket("CHK-7", { group: "Receipts", size: 8 }), ticket("CHK-8", { group: "Receipts", size: 5 }), ticket("CHK-9", { group: "Receipts" }),
    ticket("PAY-1", { outside: true }), ticket("PAY-2", { outside: true, ...done }),
  ],
  links: [
    link("CHK-1", "CHK-2"), link("CHK-2", "CHK-3"), link("CHK-3", "CHK-6"), link("CHK-1", "CHK-6"), link("PAY-1", "CHK-4"), link("PAY-2", "CHK-5"), link("CHK-7", "CHK-8"),
  ],
};

const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const edge = (laid: Laid, from: string, to: string) => laid.edges.find((e) => e.from === from && e.to === to)!;
/** Where a path starts and ends. */
const ends = (d: string) => {
  const n = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  return { start: { x: n[0], y: n[1] }, end: { x: n.at(-2), y: n.at(-1) } };
};

let view: FeatureView;
let laid: Laid;

describe("the god's-eye layout", () => {
  beforeEach(() => {
    view = buildFeature(GRAPH, [], []);
    laid = layout(view);
  });

  describe("its columns", () => {
    test("are one per wave", () => {
      expect(laid.columns.map((c) => c.wave)).toEqual([1, 2, 3, 4]);
    });

    test("run left to right in wave order", () => {
      expect(laid.columns.map((c) => c.x)).toEqual([...laid.columns.map((c) => c.x)].sort((a, b) => a - b));
    });

    test("are evenly spaced", () => {
      expect(laid.columns[2]!.x - laid.columns[1]!.x).toBe(laid.columns[1]!.x - laid.columns[0]!.x);
    });

    test("count the tickets in each wave", () => {
      expect(laid.columns.map((c) => c.count)).toEqual([5, 2, 1, 1]);
    });

    test("add up the points in a wave that has sized tickets", () => {
      expect(laid.columns[1]!.points).toBe(6);
    });

    test("give no points to a wave with no sized ticket", () => {
      const unsized = layout(buildFeature({ name: "Plain", tickets: [ticket("CHK-1")], links: [] }, [], []));
      expect(unsized.columns[0]!.points).toBeUndefined();
    });

    test("put every card at its wave's column", () => {
      expect(view.cards.every((c) => laid.nodes[c.key]!.x === laid.columns[c.wave - 1]!.x)).toBe(true);
    });
  });

  describe("its lanes", () => {
    test("are one per group, in the order the board meets them", () => {
      expect(laid.lanes.map((l) => l.group)).toEqual(["Payments", "Receipts"]);
    });

    test("count the tickets in each group", () => {
      expect(laid.lanes.map((l) => l.count)).toEqual([5, 4]);
    });

    test("stack without overlapping", () => {
      expect(laid.lanes[1]!.top).toBeGreaterThanOrEqual(laid.lanes[0]!.top + laid.lanes[0]!.height);
    });

    test("hold every card of their group, top to bottom", () => {
      const inside = view.cards.every((c) => {
        const lane = laid.lanes.find((l) => l.group === c.group)!;
        const box = laid.nodes[c.key]!;
        return box.y >= lane.top && box.y + box.h <= lane.top + lane.height;
      });
      expect(inside).toBe(true);
    });

    test("fit inside the picture's height", () => {
      expect(laid.lanes.at(-1)!.top + laid.lanes.at(-1)!.height).toBeLessThanOrEqual(laid.height);
    });

    describe("for tickets with no group", () => {
      beforeEach(() => {
        view = buildFeature({ name: "Plain", tickets: [ticket("CHK-1"), ticket("CHK-2")], links: [] }, [], []);
      });

      test("are a single unnamed lane", () => {
        expect(groupsOf(view)).toEqual([""]);
      });
    });
  });

  describe("its cards", () => {
    test("never overlap", () => {
      const boxes = Object.values(laid.nodes);
      expect(boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a, b)))).toBe(false);
    });

    test("fit inside the picture's width", () => {
      expect(Math.max(...Object.values(laid.nodes).map((b) => b.x + b.w))).toBeLessThanOrEqual(laid.width);
    });

    test("keep the critical path on one line", () => {
      expect(new Set(view.criticalPath.map((k) => laid.nodes[k]!.y)).size).toBe(1);
    });

    describe("in Titles mode", () => {
      test("are the wider size", () => {
        expect(laid.nodes["CHK-1"]!.w).toBe(CARD_SIZES.titles.width);
      });
    });

    describe("in Keys mode", () => {
      beforeEach(() => {
        laid = layout(view, { titles: false });
      });

      test("are the compact size", () => {
        expect(laid.nodes["CHK-1"]!.w).toBe(CARD_SIZES.keys.width);
      });

      test("make a narrower picture", () => {
        expect(laid.width).toBeLessThan(layout(view).width);
      });

      test("still never overlap", () => {
        const boxes = Object.values(laid.nodes);
        expect(boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a, b)))).toBe(false);
      });
    });
  });

  describe("its outside column", () => {
    test("is there when the factory has outside blockers", () => {
      expect(laid.outsideColumn).not.toBeNull();
    });

    test("sits left of the first wave", () => {
      expect(laid.outsideColumn!.x + laid.outsideColumn!.width).toBeLessThan(laid.columns[0]!.x);
    });

    test("holds every outside blocker", () => {
      expect(view.outside.every((o) => laid.nodes[o.key]!.outside && laid.nodes[o.key]!.x === laid.outsideColumn!.x)).toBe(true);
    });

    test("puts a blocker level with the ticket it holds up", () => {
      expect(laid.nodes["PAY-1"]!.y).toBe(laid.nodes["CHK-4"]!.y);
    });

    describe("with two blockers on the same ticket", () => {
      beforeEach(() => {
        view = buildFeature({
          name: "Plain", tickets: [ticket("CHK-1"), ticket("PAY-1", { outside: true }), ticket("PAY-2", { outside: true })],
          links: [link("PAY-1", "CHK-1"), link("PAY-2", "CHK-1")],
        }, [], []);
        laid = layout(view);
      });

      test("stacks them rather than overlapping", () => {
        expect(overlap(laid.nodes["PAY-1"]!, laid.nodes["PAY-2"]!)).toBe(false);
      });
    });

    describe("with blockers on tickets in two lanes", () => {
      const BLOCKERS = ["PAY-1", "PAY-2", "PAY-3", "PAY-4"];

      beforeEach(() => {
        view = buildFeature({
          name: "Two lanes",
          tickets: [ticket("CHK-1", { group: "Payments" }), ticket("CHK-2", { group: "Receipts" }), ...BLOCKERS.map((k) => ticket(k, { outside: true }))],
          links: [link("PAY-1", "CHK-1"), link("PAY-2", "CHK-1"), link("PAY-3", "CHK-1"), link("PAY-4", "CHK-2")],
        }, [], []);
      });

      for (const titles of [true, false]) {
        describe(titles ? "in Titles mode" : "in Keys mode", () => {
          beforeEach(() => {
            laid = layout(view, { titles });
          });

          test("never overlaps two of them", () => {
            const boxes = BLOCKERS.map((k) => laid.nodes[k]!);
            expect(boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a, b)))).toBe(false);
          });
        });
      }
    });

    describe("with more blockers on one ticket than its lane has rows", () => {
      const BLOCKERS = ["PAY-1", "PAY-2", "PAY-3", "PAY-4"];

      beforeEach(() => {
        view = buildFeature({
          name: "Plain", tickets: [ticket("CHK-1"), ...BLOCKERS.map((k) => ticket(k, { outside: true }))], links: BLOCKERS.map((k) => link(k, "CHK-1")),
        }, [], []);
        laid = layout(view);
      });

      test("keeps them all inside the picture's height", () => {
        expect(Math.max(...BLOCKERS.map((k) => laid.nodes[k]!.y + laid.nodes[k]!.h))).toBeLessThan(laid.height);
      });
    });

    describe("with no outside blockers", () => {
      beforeEach(() => {
        laid = layout(buildFeature({ name: "Plain", tickets: [ticket("CHK-1")], links: [] }, [], []));
      });

      test("is left out", () => {
        expect(laid.outsideColumn).toBeNull();
      });
    });
  });

  describe("its edges", () => {
    test("are one per link", () => {
      expect(laid.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(GRAPH.links.map((l) => `${l.blocker}>${l.blocked}`).sort());
    });

    test("start at the blocker's right edge", () => {
      const from = laid.nodes["CHK-2"]!;
      expect(ends(edge(laid, "CHK-2", "CHK-3").d).start).toEqual({ x: from.x + from.w, y: from.y + from.h / 2 });
    });

    test("end at the blocked ticket's left edge", () => {
      const to = laid.nodes["CHK-3"]!;
      expect(ends(edge(laid, "CHK-2", "CHK-3").d).end).toEqual({ x: to.x, y: to.y + to.h / 2 });
    });

    test("flag the links along the critical path", () => {
      expect(laid.edges.filter((e) => e.critical).map((e) => `${e.from}>${e.to}`).sort()).toEqual(["CHK-2>CHK-3", "CHK-3>CHK-6"]);
    });

    test("flag the links along the heaviest path", () => {
      expect(laid.edges.filter((e) => e.heaviest).map((e) => `${e.from}>${e.to}`)).toEqual(["CHK-7>CHK-8"]);
    });

    test("flag a link from a finished ticket as fed", () => {
      expect(edge(laid, "CHK-1", "CHK-2").fed).toBe(true);
    });

    test("leave a link from an unfinished ticket unfed", () => {
      expect(edge(laid, "CHK-2", "CHK-3").fed).toBe(false);
    });

    test("flag a link from an open outside blocker as holding", () => {
      expect(edge(laid, "PAY-1", "CHK-4").holding).toBe(true);
    });

    test("don't flag a link from a finished outside blocker as holding", () => {
      expect(edge(laid, "PAY-2", "CHK-5").holding).toBe(false);
    });

    test("flag a link from outside the factory", () => {
      expect(laid.edges.filter((e) => e.outside).map((e) => e.from).sort()).toEqual(["PAY-1", "PAY-2"]);
    });

    describe("a link that would run behind the cards between", () => {
      test("goes along a channel instead", () => {
        expect(edge(laid, "CHK-1", "CHK-6").d).toContain("H");
      });
    });

    describe("a link to the next wave", () => {
      test("is one curve", () => {
        expect(edge(laid, "CHK-1", "CHK-2").d).not.toContain("H");
      });
    });
  });
});

describe("walking a factory's links", () => {
  beforeEach(() => {
    view = buildFeature(GRAPH, [], []);
  });

  test("finds everything a ticket waits on, however far upstream", () => {
    expect([...walk(view, "CHK-6").up].sort()).toEqual(["CHK-1", "CHK-2", "CHK-3"]);
  });

  test("finds everything that waits on a ticket, however far downstream", () => {
    expect([...walk(view, "CHK-1").down].sort()).toEqual(["CHK-2", "CHK-3", "CHK-6"]);
  });

  test("counts an outside blocker as upstream", () => {
    expect([...walk(view, "CHK-4").up]).toEqual(["PAY-1"]);
  });

  test("finds what an outside blocker holds up", () => {
    expect([...walk(view, "PAY-1").down]).toEqual(["CHK-4"]);
  });

  test("finds nothing upstream of an outside blocker", () => {
    expect(walk(view, "PAY-1").up.size).toBe(0);
  });

  test("finds nothing either way for a ticket with no links", () => {
    expect(walk(view, "CHK-9")).toEqual({ up: new Set(), down: new Set() });
  });

  describe("round a loop of links", () => {
    beforeEach(() => {
      view = buildFeature({ name: "Loop", tickets: [ticket("CHK-1"), ticket("CHK-2")], links: [link("CHK-1", "CHK-2"), link("CHK-2", "CHK-1")] }, [], []);
    });

    test("stops", () => {
      expect(walk(view, "CHK-1").up.size).toBe(1);
    });

    test("leaves the ticket itself out", () => {
      expect(walk(view, "CHK-1").up.has("CHK-1")).toBe(false);
    });
  });
});

describe("framing part of the picture", () => {
  beforeEach(() => {
    view = buildFeature(GRAPH, [], []);
    laid = layout(view);
  });

  test("surrounds the tickets asked for, side to side", () => {
    const box = frame(laid, ["CHK-2", "CHK-5"])!;
    expect(["CHK-2", "CHK-5"].every((k) => laid.nodes[k]!.x >= box.x && laid.nodes[k]!.x + laid.nodes[k]!.w <= box.x + box.w)).toBe(true);
  });

  test("surrounds the tickets asked for, top to bottom", () => {
    const box = frame(laid, ["CHK-2", "CHK-5"])!;
    expect(["CHK-2", "CHK-5"].every((k) => laid.nodes[k]!.y >= box.y && laid.nodes[k]!.y + laid.nodes[k]!.h <= box.y + box.h)).toBe(true);
  });

  test("is nothing for no tickets", () => {
    expect(frame(laid, [])).toBeNull();
  });
});
