// The orbit layout is a plain module the page loads as it is; these lay out views the real engine built.
import { beforeEach, describe, expect, test } from "bun:test";
import { buildFeature } from "../src/features";
import type { FeatureGraph, FeatureTicket, FeatureView } from "../src/types";
import { arc, bearing, fitNames, link, type NamedBody, nameTall, ORBIT, type Orbit, orbit, planetRadius, polar, roman, spiral, turn, wedge, where } from "../web/orbit-layout.js";

const ticket = (key: string, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://tracker.test/browse/${key}`, ...over,
});
const done = { status: "Done", statusCategory: "done" };
const blocks = (blocker: string, blocked: string) => ({ blocker, blocked });

/**
 * Two groups over four waves. CHK-1 is done; CHK-2 → CHK-3 → CHK-6 is the critical path; CHK-4 waits on PAY-1,
 * outside and open; CHK-5 waits on PAY-2, outside and done; CHK-7 → CHK-8 is the heavier chain by points; CHK-9
 * links to nothing and has no points.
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
    blocks("CHK-1", "CHK-2"), blocks("CHK-2", "CHK-3"), blocks("CHK-3", "CHK-6"), blocks("CHK-1", "CHK-6"), blocks("PAY-1", "CHK-4"), blocks("PAY-2", "CHK-5"), blocks("CHK-7", "CHK-8"),
  ],
};

/** A factory of `groups` groups, each with a chain of two tickets. */
const grouped = (groups: number): FeatureGraph => ({
  name: "Checkout v2",
  tickets: Array.from({ length: groups }, (_, g) => [ticket(`CHK-${g * 2 + 1}`, { group: `Group ${g + 1}` }), ticket(`CHK-${g * 2 + 2}`, { group: `Group ${g + 1}` })]).flat(),
  links: Array.from({ length: groups }, (_, g) => blocks(`CHK-${g * 2 + 1}`, `CHK-${g * 2 + 2}`)),
});

/** Forty tickets in one wave of one group, every one as big as the biggest. */
const CROWD: FeatureGraph = {
  name: "Checkout v2",
  tickets: Array.from({ length: 40 }, (_, i) => ticket(`CHK-${i + 1}`, { group: "Payments", size: 8 })),
  links: [],
};

const lay = (graph: FeatureGraph) => orbit(buildFeature(graph, [], []));
const fromCentre = (p: { x: number; y: number }) => Math.hypot(p.x, p.y);
const apart = (a: { x: number; y: number }, b: typeof a) => Math.hypot(a.x - b.x, a.y - b.y);
const sectorOf = (laid: Orbit, group: string) => laid.sectors.find((s) => s.group === group)!;
const edge = (laid: Orbit, from: string, to: string) => laid.edges.find((e) => e.from === from && e.to === to)!;
const numbers = (d: string) => d.match(/-?\d+(\.\d+)?/g)!.map(Number);
/** Where a path starts and ends. */
const ends = (d: string) => {
  const n = numbers(d);
  return { start: { x: n[0]!, y: n[1]! }, end: { x: n.at(-2)!, y: n.at(-1)! } };
};
const SEAM = -90;
/** How far an angle is from the seam at the top, going the short way round. */
const fromSeam = (angle: number) => Math.abs(((angle - SEAM + 540) % 360) - 180);

let view: FeatureView;
let laid: Orbit;

describe("the orbit layout", () => {
  beforeEach(() => {
    view = buildFeature(GRAPH, [], []);
    laid = orbit(view);
  });

  describe("its rings", () => {
    test("are one per wave", () => {
      expect(laid.rings.map((r) => r.wave)).toEqual([1, 2, 3, 4]);
    });

    test("put wave 1 outermost", () => {
      expect(laid.rings[0]!.r).toBe(ORBIT.outer);
    });

    test("close in on the sun wave by wave", () => {
      expect(laid.rings.map((r) => r.r)).toEqual([...laid.rings.map((r) => r.r)].sort((a, b) => b - a));
    });

    test("are evenly spaced", () => {
      expect(laid.rings[0]!.r - laid.rings[1]!.r).toBeCloseTo(laid.rings[1]!.r - laid.rings[2]!.r);
    });

    test("stay outside the sun's own ring", () => {
      expect(Math.min(...laid.rings.map((r) => r.r))).toBeGreaterThanOrEqual(ORBIT.inner);
    });

    test("count their tickets", () => {
      expect(laid.rings.map((r) => r.count)).toEqual([5, 2, 1, 1]);
    });

    test("add up the points of the tickets that have them", () => {
      expect(laid.rings[0]!.points).toBe(8);
    });

    test("have no points when no ticket on them is sized", () => {
      expect(lay(grouped(1)).rings[0]!.points).toBeUndefined();
    });

    describe("in a factory with one wave", () => {
      beforeEach(() => {
        laid = lay({ name: "Checkout v2", tickets: [ticket("CHK-1"), ticket("CHK-2")], links: [] });
      });

      test("are a single ring", () => {
        expect(laid.rings).toHaveLength(1);
      });

      test("put it where wave 1 always is", () => {
        expect(laid.rings[0]!.r).toBe(ORBIT.outer);
      });
    });

    describe("in a factory with two waves", () => {
      test("stay close enough together to read as one chart", () => {
        const [outer, inner] = lay(grouped(1)).rings;
        expect(outer!.r - inner!.r).toBeLessThanOrEqual((ORBIT.outer - ORBIT.inner) / 2);
      });
    });

    describe("in a factory with a loop of links", () => {
      beforeEach(() => {
        laid = lay({
          name: "Checkout v2",
          tickets: [ticket("CHK-1"), ticket("CHK-2"), ticket("CHK-3"), ticket("CHK-4")],
          links: [blocks("CHK-1", "CHK-2"), blocks("CHK-3", "CHK-4"), blocks("CHK-4", "CHK-3")],
        });
      });

      test("put the looped tickets on a last ring, inside every wave's", () => {
        expect(laid.planets["CHK-3"]!.orbit).toBeLessThan(laid.planets["CHK-2"]!.orbit);
      });

      test("put the looped tickets on the same ring", () => {
        expect(laid.planets["CHK-3"]!.orbit).toBe(laid.planets["CHK-4"]!.orbit);
      });
    });
  });

  describe("its sectors", () => {
    test("are one per group, in the order the board meets them", () => {
      expect(laid.sectors.map((s) => s.group)).toEqual(["Payments", "Receipts"]);
    });

    test("count their tickets", () => {
      expect(laid.sectors.map((s) => s.count)).toEqual([5, 4]);
    });

    test("run clockwise without overlapping", () => {
      expect(laid.sectors[1]!.from).toBeGreaterThan(laid.sectors[0]!.to);
    });

    test("leave the seam at the top clear, for the rings' names", () => {
      expect(Math.min(...laid.sectors.flatMap((s) => [fromSeam(s.from), fromSeam(s.to)]))).toBeGreaterThan(5);
    });

    test("fit in one turn of the chart", () => {
      expect(laid.sectors.at(-1)!.to - laid.sectors[0]!.from).toBeLessThan(360);
    });

    test("give the more crowded group the wider sector", () => {
      const span = (group: string) => sectorOf(laid, group).to - sectorOf(laid, group).from;
      expect(span("Receipts")).toBeGreaterThan(span("Payments"));
    });

    describe("for a factory with one group", () => {
      beforeEach(() => {
        laid = lay(grouped(1));
      });

      test("are a single sector", () => {
        expect(laid.sectors).toHaveLength(1);
      });

      test("give it nearly the whole turn", () => {
        expect(laid.sectors[0]!.to - laid.sectors[0]!.from).toBeGreaterThan(330);
      });
    });

    describe("for a factory with three groups", () => {
      beforeEach(() => {
        laid = lay(grouped(3));
      });

      test("are three sectors", () => {
        expect(laid.sectors).toHaveLength(3);
      });

      test("are equal when the groups are equally crowded", () => {
        const spans = laid.sectors.map((s) => s.to - s.from);
        expect(spans[0]).toBeCloseTo(spans[2]!);
      });
    });

    describe("for a factory with seven groups", () => {
      beforeEach(() => {
        laid = lay(grouped(7));
      });

      test("are seven sectors", () => {
        expect(laid.sectors).toHaveLength(7);
      });

      test("never overlap", () => {
        const gaps = laid.sectors.slice(1).map((s, i) => s.from - laid.sectors[i]!.to);
        expect(Math.min(...gaps)).toBeGreaterThan(0);
      });

      test("fit in one turn of the chart", () => {
        expect(laid.sectors.at(-1)!.to - laid.sectors[0]!.from).toBeLessThan(360);
      });
    });

    describe("for a factory with fifty groups", () => {
      beforeEach(() => {
        laid = lay(grouped(50));
      });

      test("are fifty sectors", () => {
        expect(laid.sectors).toHaveLength(50);
      });

      test("each still have some width", () => {
        expect(Math.min(...laid.sectors.map((s) => s.to - s.from))).toBeGreaterThan(0);
      });

      test("never overlap", () => {
        const gaps = laid.sectors.slice(1).map((s, i) => s.from - laid.sectors[i]!.to);
        expect(Math.min(...gaps)).toBeGreaterThan(0);
      });

      test("fit in one turn of the chart", () => {
        expect(laid.sectors.at(-1)!.to - laid.sectors[0]!.from).toBeLessThan(360);
      });

      test("keep every planet in its group's sector", () => {
        const strays = Object.keys(laid.planets).filter((key) => {
          const s = sectorOf(laid, `Group ${Math.ceil(Number(key.slice(4)) / 2)}`);
          const { angle } = laid.planets[key]!;
          return angle < s.from || angle > s.to;
        });
        expect(strays).toEqual([]);
      });
    });

    describe("for tickets with no group", () => {
      test("are one unnamed sector", () => {
        expect(lay({ name: "Checkout v2", tickets: [ticket("CHK-1"), ticket("CHK-2")], links: [] }).sectors.map((s) => s.group)).toEqual([""]);
      });
    });
  });

  describe("its planets", () => {
    test("are one per ticket of the factory", () => {
      expect(Object.keys(laid.planets).sort()).toEqual(view.cards.map((c) => c.key).sort());
    });

    test("leave outside blockers to the comets", () => {
      expect(laid.planets["PAY-1"]).toBeUndefined();
    });

    test("sit on their wave's ring", () => {
      expect(laid.planets["CHK-3"]!.orbit).toBe(laid.rings[2]!.r);
    });

    test("stay in their group's sector", () => {
      const strays = view.cards.filter((c) => {
        const s = sectorOf(laid, c.group ?? "");
        const { angle } = laid.planets[c.key]!;
        return angle <= s.from || angle >= s.to;
      });
      expect(strays.map((c) => c.key)).toEqual([]);
    });

    test("are bigger for more points", () => {
      expect(laid.planets["CHK-7"]!.r).toBeGreaterThan(laid.planets["CHK-8"]!.r);
    });

    test("are smallest with no points", () => {
      expect(laid.planets["CHK-9"]!.r).toBe(Math.min(...Object.values(laid.planets).map((p) => p.r)));
    });

    test("are big enough to hit with no points", () => {
      expect(laid.planets["CHK-9"]!.r).toBeGreaterThanOrEqual(8);
    });

    test("on the same ring never share an angle", () => {
      const angles = view.cards.filter((c) => c.wave === 1).map((c) => laid.planets[c.key]!.angle.toFixed(2));
      expect(new Set(angles).size).toBe(angles.length);
    });

    test("are placed the same way every time", () => {
      expect(orbit(view).planets).toEqual(laid.planets);
    });

    describe("on a crowded ring", () => {
      beforeEach(() => {
        view = buildFeature(CROWD, [], []);
        laid = orbit(view);
      });

      test("shrink together", () => {
        expect(laid.planets["CHK-1"]!.r).toBeLessThan(planetRadius(8, 8));
      });

      test("never overlap", () => {
        const keys = Object.keys(laid.planets);
        const touching = keys.flatMap((a, i) => keys.slice(i + 1).filter((b) => apart(where(laid, a)!, where(laid, b)!) < laid.planets[a]!.r + laid.planets[b]!.r));
        expect(touching).toEqual([]);
      });

      test("stay big enough to see", () => {
        expect(laid.planets["CHK-1"]!.r).toBeGreaterThan(2);
      });
    });

    describe("in a factory with many waves", () => {
      test("are no wider than the gap between two rings", () => {
        const chain: FeatureGraph = {
          name: "Checkout v2",
          tickets: Array.from({ length: 12 }, (_, i) => ticket(`CHK-${i + 1}`, { size: 8 })),
          links: Array.from({ length: 11 }, (_, i) => blocks(`CHK-${i + 1}`, `CHK-${i + 2}`)),
        };
        const many = lay(chain);
        expect(many.planets["CHK-1"]!.r * 2).toBeLessThan(many.rings[0]!.r - many.rings[1]!.r);
      });
    });
  });

  describe("a planet's radius", () => {
    test("is the smallest for a ticket with no points", () => {
      expect(planetRadius(undefined, 8, { min: 5, max: 20 })).toBe(5);
    });

    test("is the smallest for zero points", () => {
      expect(planetRadius(0, 8, { min: 5, max: 20 })).toBe(5);
    });

    test("is the smallest for points below zero", () => {
      expect(planetRadius(-3, 8, { min: 5, max: 20 })).toBe(5);
    });

    test("is the largest for the factory's biggest ticket", () => {
      expect(planetRadius(8, 8, { min: 5, max: 20 })).toBe(20);
    });

    test("never goes past the largest", () => {
      expect(planetRadius(80, 8, { min: 5, max: 20 })).toBe(20);
    });

    test("grows with area, not width, so four times the points is twice the growth", () => {
      expect(planetRadius(4, 16, { min: 0, max: 20 })).toBe(planetRadius(1, 16, { min: 0, max: 20 }) * 2);
    });

    test("is the smallest when no ticket in the factory has points", () => {
      expect(planetRadius(undefined, 0, { min: 5, max: 20 })).toBe(5);
    });
  });

  describe("the critical path's spiral", () => {
    test("lists the path's tickets from the outer ring in", () => {
      expect(laid.spiral).toEqual(["CHK-2", "CHK-3", "CHK-6"]);
    });

    test("turns the same way at every wave", () => {
      const angles = laid.spiral.map((k) => laid.planets[k]!.angle);
      expect(angles).toEqual([...angles].sort((a, b) => a - b));
    });

    test("moves on at every wave", () => {
      const angles = laid.spiral.map((k) => laid.planets[k]!.angle);
      expect(Math.min(...angles.slice(1).map((a, i) => a - angles[i]!))).toBeGreaterThan(10);
    });

    test("is empty when the factory has no critical path", () => {
      expect(orbit({ ...view, criticalPath: [] }).spiral).toEqual([]);
    });

    describe("as a line", () => {
      let d: string;

      beforeEach(() => {
        d = spiral(laid.spiral.map((k) => where(laid, k)!));
      });

      test("starts at the path's first planet", () => {
        expect(apart(ends(d).start, where(laid, "CHK-2")!)).toBeLessThan(0.2);
      });

      test("ends on the sun", () => {
        expect(fromCentre(ends(d).end)).toBeCloseTo(ORBIT.sun, 0);
      });

      test("passes through every planet on the path", () => {
        const n = numbers(d);
        const stops = Array.from({ length: (n.length - 2) / 6 }, (_, i) => ({ x: n[6 + i * 6]!, y: n[7 + i * 6]! }));
        const missed = laid.spiral.slice(1).filter((k) => !stops.some((s) => apart(s, where(laid, k)!) < 0.2));
        expect(missed).toEqual([]);
      });

      test("is nothing for no planets", () => {
        expect(spiral([])).toBe("");
      });
    });
  });

  describe("its comets", () => {
    test("are one per outside blocker", () => {
      expect(Object.keys(laid.comets).sort()).toEqual(["PAY-1", "PAY-2"]);
    });

    test("fly outside the outermost ring", () => {
      expect(laid.comets["PAY-1"]!.orbit).toBeGreaterThan(ORBIT.outer);
    });

    test("stay inside the chart's limb", () => {
      expect(laid.comets["PAY-1"]!.orbit).toBeLessThan(ORBIT.limb);
    });

    test("name the tickets they hold up", () => {
      expect(laid.comets["PAY-1"]!.targets).toEqual(["CHK-4"]);
    });

    test("sit near the ticket they hold up", () => {
      expect(Math.abs(laid.comets["PAY-1"]!.angle - laid.planets["CHK-4"]!.angle)).toBeLessThan(30);
    });

    test("don't sit right over the ticket they hold up", () => {
      expect(Math.abs(laid.comets["PAY-1"]!.angle - laid.planets["CHK-4"]!.angle)).toBeGreaterThan(4);
    });

    test("are open while the blocker is", () => {
      expect(laid.comets["PAY-1"]!.open).toBe(true);
    });

    test("are closed once the blocker is done", () => {
      expect(laid.comets["PAY-2"]!.open).toBe(false);
    });

    describe("when several hold up the same ticket", () => {
      beforeEach(() => {
        laid = lay({
          name: "Checkout v2",
          tickets: [ticket("CHK-1"), ticket("PAY-1", { outside: true }), ticket("PAY-2", { outside: true }), ticket("PAY-3", { outside: true })],
          links: [blocks("PAY-1", "CHK-1"), blocks("PAY-2", "CHK-1"), blocks("PAY-3", "CHK-1")],
        });
      });

      test("keep apart from each other", () => {
        const angles = Object.values(laid.comets).map((c) => c.angle).sort((a, b) => a - b);
        expect(Math.min(...angles.slice(1).map((a, i) => a - angles[i]!))).toBeGreaterThan(10);
      });
    });
  });

  describe("its links", () => {
    test("are one per blocker", () => {
      expect(laid.edges).toHaveLength(7);
    });

    test("mark a step of the critical path", () => {
      expect(edge(laid, "CHK-2", "CHK-3").critical).toBe(true);
    });

    test("don't mark a link that joins the path from off it", () => {
      expect(edge(laid, "CHK-1", "CHK-6").critical).toBe(false);
    });

    test("mark a step of the heaviest chain", () => {
      expect(edge(laid, "CHK-7", "CHK-8").heaviest).toBe(true);
    });

    test("mark a comet that still holds its ticket", () => {
      expect(edge(laid, "PAY-1", "CHK-4").holding).toBe(true);
    });

    test("don't mark a comet whose blocker is done as holding", () => {
      expect(edge(laid, "PAY-2", "CHK-5").holding).toBe(false);
    });

    test("mark a link whose blocker has delivered", () => {
      expect(edge(laid, "CHK-1", "CHK-2").fed).toBe(true);
    });

    test("say which come from outside", () => {
      expect(laid.edges.filter((e) => e.outside).map((e) => e.from).sort()).toEqual(["PAY-1", "PAY-2"]);
    });

    describe("as a line", () => {
      const p = { x: 300, y: 0 };
      const q = { x: 0, y: 300 };

      test("starts at the blocker", () => {
        expect(ends(link(p, q)).start).toEqual(p);
      });

      test("ends at the ticket it blocks", () => {
        expect(ends(link(p, q)).end).toEqual(q);
      });

      test("bows toward the sun", () => {
        const [, , cx, cy] = numbers(link(p, q));
        expect(fromCentre({ x: cx!, y: cy! })).toBeLessThan(fromCentre({ x: 150, y: 150 }));
      });
    });
  });

  describe("the drift", () => {
    test("hasn't moved a ring at the start", () => {
      expect(turn(1, 0)).toBe(0);
    });

    test("moves a ring as time passes", () => {
      expect(turn(1, 2000)).not.toBe(0);
    });

    test("moves each ring at its own pace", () => {
      expect(turn(1, 2000)).not.toBe(turn(2, 2000));
    });

    test("never carries a ring far enough to leave its sector's neighbourhood", () => {
      const furthest = Math.max(...Array.from({ length: 600 }, (_, i) => Math.abs(turn(3, i * 500))));
      expect(furthest).toBeLessThanOrEqual(4);
    });

    describe("of a planet", () => {
      test("starts where the layout put it", () => {
        expect(where(laid, "CHK-7")!.angle).toBe(laid.planets["CHK-7"]!.angle);
      });

      test("carries it round its ring", () => {
        expect(where(laid, "CHK-7", 5000)!.angle).toBeCloseTo(laid.planets["CHK-7"]!.angle + turn(1, 5000));
      });

      test("keeps it on its ring", () => {
        expect(fromCentre(where(laid, "CHK-7", 5000)!)).toBeCloseTo(laid.planets["CHK-7"]!.orbit);
      });
    });

    describe("of a comet", () => {
      test("leaves it where it is", () => {
        expect(where(laid, "PAY-1", 5000)).toEqual(where(laid, "PAY-1"));
      });
    });

    describe("of a ticket the chart doesn't have", () => {
      test("is nowhere", () => {
        expect(where(laid, "CHK-99")).toBeNull();
      });
    });
  });

  describe("its drawing aids", () => {
    describe("a ring's numeral", () => {
      test("is I for wave 1", () => {
        expect(roman(1)).toBe("I");
      });

      test("subtracts for four", () => {
        expect(roman(4)).toBe("IV");
      });

      test("subtracts for nine", () => {
        expect(roman(9)).toBe("IX");
      });

      test("adds up past ten", () => {
        expect(roman(14)).toBe("XIV");
      });
    });

    describe("a point by angle", () => {
      test("is east of the centre at no angle", () => {
        expect(polar(100, 0)).toEqual({ x: 100, y: 0 });
      });

      test("is below the centre a quarter turn on, the way a screen counts", () => {
        expect(polar(100, 90).y).toBeCloseTo(100);
      });
    });

    describe("a bearing", () => {
      test("points from one body to another", () => {
        expect(bearing({ x: 0, y: 0 }, { x: 0, y: 50 })).toBeCloseTo(90);
      });
    });

    describe("a sector's ground", () => {
      test("is a closed shape", () => {
        expect(wedge(0, 90, 100, 200).endsWith("Z")).toBe(true);
      });

      test("takes the long way round for more than half a turn", () => {
        expect(wedge(0, 270, 100, 200)).toContain("A200 200 0 1 1");
      });
    });

    describe("the arc a sector's name is set on", () => {
      test("runs clockwise", () => {
        expect(ends(arc(0, 90, 100)).start).toEqual({ x: 100, y: 0 });
      });

      test("runs the other way when flipped, so a name at the foot reads upright", () => {
        expect(ends(arc(0, 90, 100, true)).end).toEqual({ x: 100, y: 0 });
      });
    });
  });
});

describe("the names on an orbit chart", () => {
  /** A body 10px across at (x, y), its name above it: a key 40px wide, a title 100px and one more line 80px. */
  const body = (key: string, x: number, y: number, over: Partial<NamedBody> = {}): NamedBody => ({
    key, x, edge: y - 5, below: false, box: { x0: x - 5, x1: x + 5, y0: y - 5, y1: y + 5 },
    widths: [40, 100, 80], heights: [15, 14, 13], rank: 1, r: 5, ...over,
  });
  const lines = (bodies: NamedBody[], detail: "keys" | "titles" | "more", titles = false) =>
    Object.fromEntries([...fitNames(bodies, detail, titles)].map(([key, fit]) => [key, fit.lines]));

  describe("a body with nothing near it", () => {
    let alone: NamedBody[];

    beforeEach(() => {
      alone = [body("A-1", 0, 0)];
    });

    test("says its key alone far out", () => {
      expect(lines(alone, "keys")).toEqual({ "A-1": 1 });
    });

    test("says its title too far out, once titles are asked for", () => {
      expect(lines(alone, "keys", true)).toEqual({ "A-1": 2 });
    });

    test("says its title closer in", () => {
      expect(lines(alone, "titles")).toEqual({ "A-1": 2 });
    });

    test("says everything close in", () => {
      expect(lines(alone, "more")).toEqual({ "A-1": 3 });
    });

    test("is not squeezed", () => {
      expect(fitNames(alone, "more").get("A-1")!.squeezed).toBe(false);
    });
  });

  describe("a body with no title and nothing more to say", () => {
    test("says its key alone, however close", () => {
      expect(lines([body("X-1", 0, 0, { widths: [40, 0, 0], heights: [15, 14, 0] })], "more")).toEqual({ "X-1": 1 });
    });
  });

  describe("two bodies whose titles would run into each other", () => {
    test("gives the title to the lower rank", () => {
      expect(lines([body("A-1", 0, 0, { rank: 2 }), body("A-2", 80, 0, { rank: 1 })], "titles")).toEqual({ "A-1": 1, "A-2": 2 });
    });

    test("gives it to the bigger of two with one rank", () => {
      expect(lines([body("A-1", 0, 0, { r: 9 }), body("A-2", 80, 0)], "titles")).toEqual({ "A-1": 2, "A-2": 1 });
    });

    test("gives it to the lit one, whatever its rank", () => {
      expect(lines([body("A-1", 0, 0, { rank: 2, lit: "name" }), body("A-2", 80, 0, { rank: 1 })], "titles")).toEqual({ "A-1": 2, "A-2": 1 });
    });
  });

  describe("a body right under another's disc", () => {
    let crowded: NamedBody[];
    const under = (lit?: "name" | "key") => [body("A-1", 0, 0, { lit }), body("A-2", 0, -12)];

    beforeEach(() => {
      crowded = under();
    });

    test("says nothing", () => {
      expect(lines(crowded, "keys")["A-1"]).toBe(0);
    });

    test("says its key once it's found", () => {
      expect(lines(under("key"), "keys")["A-1"]).toBe(1);
    });

    test("says its title once it's lit", () => {
      expect(lines(under("name"), "keys")["A-1"]).toBe(2);
    });

    test("is squeezed once it's lit", () => {
      expect(fitNames(under("name"), "keys").get("A-1")!.squeezed).toBe(true);
    });
  });

  describe("how tall a name is", () => {
    test("is nothing with no lines", () => {
      expect(nameTall([15, 14, 13], 0)).toBe(0);
    });

    test("is its lines and the gap to its planet", () => {
      expect(nameTall([15, 14, 13], 2)).toBe(32);
    });
  });
});
