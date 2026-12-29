// The god's-eye layout is a plain module the page loads as it is; these lay out views the real engine built.
import { beforeEach, describe, expect, test } from "bun:test";
import { buildFeature } from "../src/features";
import type { FeatureGraph, FeatureTicket, FeatureView } from "../src/types";
import { BIG_GRAPH, BIG_WAVES } from "./fixtures/big-factory";
import { CARD_SIZE, detailAt, frame, groupsOf, insideAt, keyPad, labelAt, type Laid, layout, pinchRange, startScale, walk, ZOOM } from "../web/factory-layout.js";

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

    test("are the one card size", () => {
      expect(laid.nodes["CHK-1"]!.w).toBe(CARD_SIZE.width);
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

      beforeEach(() => {
        laid = layout(view);
      });

      test("never overlaps two of them", () => {
        const boxes = BLOCKERS.map((k) => laid.nodes[k]!);
        expect(boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a, b)))).toBe(false);
      });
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

describe("the god's-eye layout of a big factory", () => {
  type Lane = Laid["lanes"][number];
  const lane = (group: string) => laid.lanes.find((l) => l.group === group)!;
  const sideBySide = (a: Lane, b: Lane) => a.x + a.width <= b.x || b.x + b.width <= a.x;
  const stacked = (a: Lane, b: Lane) => a.top + a.height <= b.top || b.top + b.height <= a.top;

  beforeEach(() => {
    view = buildFeature(BIG_GRAPH, [], []);
    laid = layout(view);
  });

  test("has a column for each of its waves", () => {
    expect(laid.columns.length).toBe(BIG_WAVES);
  });

  test("has a lane for each of its groups", () => {
    expect(laid.lanes.length).toBe(13);
  });

  describe("a lane", () => {
    test("starts at its group's first wave", () => {
      expect(lane("Handover").x).toBeGreaterThan(laid.columns[11]!.x);
    });

    test("ends at its group's last wave", () => {
      expect(lane("Survey").x + lane("Survey").width).toBeLessThan(laid.columns[1]!.x);
    });

    test("holds every card of its group, side to side", () => {
      const inside = view.cards.every((c) => {
        const box = laid.nodes[c.key]!;
        return box.x >= lane(c.group!).x && box.x + box.w <= lane(c.group!).x + lane(c.group!).width;
      });
      expect(inside).toBe(true);
    });

    test("holds every card of its group, top to bottom", () => {
      const inside = view.cards.every((c) => {
        const box = laid.nodes[c.key]!;
        return box.y >= lane(c.group!).top && box.y + box.h <= lane(c.group!).top + lane(c.group!).height;
      });
      expect(inside).toBe(true);
    });

    test("that starts after another has ended sits beside it, not under it", () => {
      expect(lane("Handover").top).toBe(lane("Survey").top);
    });

    test("never overlaps another", () => {
      const clear = laid.lanes.every((a, i) => laid.lanes.slice(i + 1).every((b) => sideBySide(a, b) || stacked(a, b)));
      expect(clear).toBe(true);
    });
  });

  test("is shorter than its lanes stacked one under another", () => {
    expect(laid.height).toBeLessThan(laid.lanes.reduce((sum, l) => sum + l.height, 0));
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

describe("the god's-eye camera", () => {
  const PICTURE = { width: 1000, height: 500 };
  /** A stage this wide, and tall enough that the width decides. */
  const wide = (width: number) => ({ width, height: 4000 });

  describe("opening with Titles", () => {
    test("shows the whole width when it fits at a readable size", () => {
      expect(startScale(wide(820), PICTURE, true).start).toBeCloseTo(0.82, 5);
    });

    test("opens no smaller than a title can be read", () => {
      expect(startScale(wide(500), PICTURE, true).start).toBe(ZOOM.titlesMin);
    });

    test("opens no bigger than its most", () => {
      expect(startScale(wide(2000), PICTURE, true).start).toBe(ZOOM.startMax);
    });

    test("stays on Titles while half the factory shows at a readable size", () => {
      expect(startScale(wide(500), PICTURE, true).titles).toBe(true);
    });

    describe("on a stage too short for the whole height", () => {
      test("opens with the whole height in view when a title can still be read", () => {
        expect(startScale({ width: 2000, height: 400 }, PICTURE, true).start).toBeCloseTo(0.8, 5);
      });
    });

    describe("on a factory far bigger than the stage", () => {
      const STAGE = { width: 300, height: 100 };

      test("opens on Keys instead", () => {
        expect(startScale(STAGE, PICTURE, true).titles).toBe(false);
      });

      test("opens with the whole factory in view", () => {
        expect(startScale(STAGE, PICTURE, true).start).toBeCloseTo(0.2, 5);
      });

      describe("when the reader asked for Titles here", () => {
        test("stays on Titles", () => {
          expect(startScale(STAGE, PICTURE, true, true).titles).toBe(true);
        });

        test("opens where a title can be read", () => {
          expect(startScale(STAGE, PICTURE, true, true).start).toBe(ZOOM.titlesMin);
        });
      });
    });
  });

  describe("opening with Keys", () => {
    test("shows the whole width on a narrow stage", () => {
      expect(startScale(wide(500), PICTURE, false).start).toBeCloseTo(0.5, 5);
    });

    test("shows the whole height on a short stage", () => {
      expect(startScale({ width: 2000, height: 150 }, PICTURE, false).start).toBeCloseTo(0.3, 5);
    });

    test("opens no bigger than a card showing its key alone", () => {
      expect(startScale(wide(2000), PICTURE, false).start).toBe(ZOOM.keysMax);
    });

    test("shows a card's key alone", () => {
      expect(detailAt(startScale(wide(2000), PICTURE, false).start)).toBe("keys");
    });
  });

  describe("the whole picture", () => {
    test("is never further out than the floor", () => {
      expect(startScale(wide(100), PICTURE, true).whole).toBe(ZOOM.floor);
    });
  });

  describe("a pinch", () => {
    test("goes out as far as the whole width, below where Titles opens", () => {
      expect(pinchRange(wide(500), PICTURE, true).min).toBeCloseTo(0.5, 5);
    });

    test("goes out no further than where it opened, when that's further out than the whole width", () => {
      expect(pinchRange(wide(2000), PICTURE, false).min).toBe(ZOOM.keysMax);
    });

    test("goes in as far as the most", () => {
      expect(pinchRange(wide(820), PICTURE, true).max).toBe(ZOOM.most);
    });
  });

  describe("what a card shows", () => {
    test("is its number alone just below farBelow", () => {
      expect(detailAt(ZOOM.farBelow - 0.001)).toBe("far");
    });

    test("is its key from farBelow", () => {
      expect(detailAt(ZOOM.farBelow)).toBe("keys");
    });

    test("is its key alone just below keysBelow", () => {
      expect(detailAt(ZOOM.keysBelow - 0.001)).toBe("keys");
    });

    test("is its title from keysBelow", () => {
      expect(detailAt(ZOOM.keysBelow)).toBe("titles");
    });

    test("is still its title just below moreFrom", () => {
      expect(detailAt(ZOOM.moreFrom - 0.001)).toBe("titles");
    });

    test("is everything from moreFrom", () => {
      expect(detailAt(ZOOM.moreFrom)).toBe("more");
    });

    test("is its title wherever Titles opens", () => {
      expect(detailAt(ZOOM.titlesMin)).toBe("titles");
    });
  });

  describe("a card's insides", () => {
    test("grow no bigger than their most, where a card shows its key", () => {
      expect(insideAt(ZOOM.farBelow)).toBe(2.2);
    });

    test("keep a number nearly full size on screen, with the whole of a big factory in view", () => {
      expect(insideAt(0.25) * 0.25).toBeCloseTo(0.95, 5);
    });

    test("keep a key nearly full size on screen, just out of Titles", () => {
      expect(insideAt(0.6) * 0.6).toBeCloseTo(0.95, 5);
    });

    test("are the picture's own size between the key and the close in", () => {
      expect(insideAt(0.8)).toBe(1);
    });

    test("stop growing on screen close in", () => {
      expect(insideAt(ZOOM.most) * ZOOM.most).toBeCloseTo(1, 5);
    });
  });

  describe("a wave's or a lane's name", () => {
    test("is the picture's own size where a title can be read", () => {
      expect(labelAt(1)).toBe(1);
    });

    test("is drawn bigger far out, to stay readable on screen", () => {
      expect(labelAt(0.4) * 0.4).toBeCloseTo(0.8, 5);
    });

    test("grows no bigger than its most", () => {
      expect(labelAt(ZOOM.floor)).toBe(3.4);
    });
  });

  describe("a card's key, as something to click", () => {
    /** How tall the key is on screen at a zoom: its line and the padding either side, drawn as big as the card's insides are. */
    const onScreen = (scale: number) => (14 + 2 * keyPad(scale)) * insideAt(scale) * scale;

    test("is 24px tall on screen where a card shows its title", () => {
      expect(onScreen(0.7)).toBeCloseTo(24, 5);
    });

    test("is 24px tall on screen where a card shows its key alone", () => {
      expect(onScreen(0.4)).toBeCloseTo(24, 5);
    });

    test("is 24px tall on screen close in", () => {
      expect(onScreen(2)).toBeCloseTo(24, 5);
    });

    test("is as tall as the card, far out, where the card is smaller than that", () => {
      expect(onScreen(0.25)).toBeCloseTo(CARD_SIZE.height * 0.25, 5);
    });
  });
});
