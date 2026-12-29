// Where everything in a factory's orbit picture goes: shipping is the sun, a ring per wave with wave 1 outermost, a
// sector per group, a planet per ticket sized by its points, the critical path as a spiral, and a comet per blocker
// outside the factory. Pure: it takes a FeatureView and touches no page, so the tests import it as it is.
// Angles are in degrees, clockwise from east as SVG draws them, and the centre is (0, 0).
import { groupsOf } from "./factory-layout.js";

/** The chart's radii, in the units of a square `size` across. */
export const ORBIT = { size: 1000, sun: 34, inner: 112, outer: 360, comets: 410, limb: 452, names: 478 };
/** The gap at the top of the chart, where the rings are named, and the gap between two groups' sectors. */
const SEAM = { at: -90, width: 16, between: 8 };
const MAX_STEP = 124; // rings no further apart than this, so a factory with few waves doesn't leave a hole
const PLANET = { min: 9, max: 22, gap: 26 }; // `gap` is the room a planet keeps for its label
const SWAY = 4; // how far a ring drifts either way, in degrees: small enough that a group stays in its sector
const CURL = 15; // how far round a ticket sits from the ones it waits on, so every chain curls inward like the spiral
const COMET_LEAD = 9; // how far a comet sits from the ticket it holds up, so neither covers the other
const COMET_APART = 13;

const rad = (deg) => (deg * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const n1 = (v) => Number(v.toFixed(1));
const isDone = (t) => t.statusCategory === "done";
const follows = (chain, from, to) => {
  const i = chain.indexOf(from);
  return i >= 0 && chain[i + 1] === to;
};
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** The point `r` from the centre at `angle`. */
export function polar(r, angle) {
  return { x: r * Math.cos(rad(angle)), y: r * Math.sin(rad(angle)) };
}

/**
 * A planet's radius for a ticket's size, between `min` and `max`. Its area grows with the points, measured against
 * the factory's largest ticket; a ticket with no points, or none that count, is the smallest planet.
 */
export function planetRadius(size, largest, { min = PLANET.min, max = PLANET.max } = {}) {
  if (!(size > 0) || !(largest > 0)) return min;
  return min + (max - min) * Math.sqrt(Math.min(size, largest) / largest);
}

/** A wave's number as the old charts wrote them. */
export function roman(n) {
  const marks = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let out = "";
  for (const [value, mark] of marks) for (; n >= value; n -= value) out += mark;
  return out;
}

/** How far a wave's ring has drifted after `ms`: a slow sway, each ring at its own pace, and none at the start. */
export function turn(wave, ms) {
  return SWAY * Math.sin((ms / (24_000 + wave * 6_000)) * 2 * Math.PI);
}

/** A sector for each group, clockwise from the seam, as wide as the group is crowded. */
function sectorsOf(view, radius) {
  const groups = groupsOf(view);
  const crowd = (group) => {
    const perWave = new Map();
    for (const c of view.cards) if ((c.group ?? "") === group) perWave.set(c.wave, (perWave.get(c.wave) ?? 0) + 1);
    return 1 + Math.max(0, ...[...perWave].map(([wave, count]) => count * Math.sqrt(ORBIT.outer / radius(wave))));
  };
  const weights = groups.map(crowd);
  const total = weights.reduce((sum, w) => sum + w, 0);
  // The gaps between sectors never take more than a quarter of the turn, however many groups there are.
  const between = Math.min(SEAM.between, ((360 - SEAM.width) * 0.25) / groups.length);
  const room = 360 - SEAM.width - between * (groups.length - 1);
  let from = SEAM.at + SEAM.width / 2;
  return groups.map((group, i) => {
    const span = (room * weights[i]) / total;
    const sector = { group, from, to: from + span, mid: from + span / 2, count: view.cards.filter((c) => (c.group ?? "") === group).length };
    from += span + between;
    return sector;
  });
}

/** Spreads sorted angles so none is nearer its neighbour than `apart`, keeping them between `lo` and `hi`. */
function spread(angles, apart, lo, hi) {
  const out = [...angles];
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], i ? out[i - 1] + apart : lo);
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i], i < out.length - 1 ? out[i + 1] - apart : hi);
  return out;
}

/**
 * Each ticket's angle. The critical path's tickets step round their sector wave by wave, which is what makes the
 * path a spiral; every other ticket is pulled toward the tickets it links to, a little further round than the ones
 * it waits on, so links run short and a ticket's name is clear of its blocker's.
 */
function anglesOf(view, sectors, waves) {
  const own = new Set(view.cards.map((c) => c.key));
  const angle = new Map();
  const target = (card, sector) => {
    const span = sector.to - sector.from;
    const sweep = Math.min(span * 0.7, 38 * (waves - 1));
    return sector.mid - sweep / 2 + sweep * (waves > 1 ? (card.wave - 1) / (waves - 1) : 0.5);
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let wave = 1; wave <= waves; wave++) {
      for (const sector of sectors) {
        const cards = view.cards.filter((c) => c.wave === wave && (c.group ?? "") === sector.group);
        if (!cards.length) continue;
        const step = (sector.to - sector.from) / cards.length;
        const want = new Map(cards.map((c) => {
          if (c.critical) return [c.key, target(c, sector)];
          const placed = (keys, curl) => keys.filter((k) => own.has(k) && angle.has(k)).map((k) => angle.get(k) + curl);
          const linked = [...placed(c.blockedBy, CURL), ...placed(c.blocks, -CURL)];
          return [c.key, linked.length ? clamp(mean(linked), sector.from, sector.to) : undefined];
        }));
        // A ticket that links to nothing placed yet keeps its turn in key order: the view's cards come sorted.
        const order = [...cards].sort((a, b) => (want.get(a.key) ?? Infinity) - (want.get(b.key) ?? Infinity));
        const wished = order.map((c, i) => want.get(c.key) ?? sector.from + (i + 0.5) * step);
        const placed = spread(wished, step * 0.7, sector.from + step * 0.15, sector.to - step * 0.15);
        order.forEach((c, i) => angle.set(c.key, placed[i]));
      }
    }
  }
  return angle;
}

/** One scale for every planet, small enough that the most crowded stretch of a ring keeps its planets apart. */
function crowding(view, sectors, radius, sizeOf) {
  let fit = 1;
  for (const sector of sectors) {
    const perWave = new Map();
    for (const c of view.cards) if ((c.group ?? "") === sector.group) perWave.set(c.wave, [...(perWave.get(c.wave) ?? []), c]);
    for (const [wave, cards] of perWave) {
      const arc = (radius(wave) * rad(sector.to - sector.from) * 0.7) / cards.length;
      fit = Math.min(fit, arc / (2 * Math.max(...cards.map(sizeOf)) + PLANET.gap));
    }
  }
  return clamp(fit, 0.3, 1);
}

/**
 * Lays a factory out as an orbit chart. Gives a ring per wave (wave 1 outermost, and whatever the engine put in a
 * last wave innermost), a sector per group, a planet per ticket and a comet per outside blocker by key, a link per
 * blocker, and the critical path's keys in order.
 */
export function orbit(view) {
  const waves = Math.max(1, ...view.cards.map((c) => c.wave));
  const step = waves > 1 ? Math.min(MAX_STEP, (ORBIT.outer - ORBIT.inner) / (waves - 1)) : 0;
  const radius = (wave) => ORBIT.outer - (wave - 1) * step;

  const sectors = sectorsOf(view, radius);
  const angle = anglesOf(view, sectors, waves);

  const largest = Math.max(0, ...view.cards.map((c) => c.size ?? 0));
  const max = step ? Math.min(PLANET.max, step * 0.3) : PLANET.max;
  const bounds = { min: Math.min(PLANET.min, max * 0.6), max };
  const sizeOf = (c) => planetRadius(c.size, largest, bounds);
  const fit = crowding(view, sectors, radius, sizeOf);

  const planets = {};
  for (const c of view.cards) planets[c.key] = { wave: c.wave, orbit: radius(c.wave), angle: angle.get(c.key), r: n1(sizeOf(c) * fit) };

  const rings = Array.from({ length: waves }, (_, i) => {
    const cards = view.cards.filter((c) => c.wave === i + 1);
    const sized = cards.filter((c) => c.size !== undefined);
    return { wave: i + 1, r: radius(i + 1), count: cards.length, ...(sized.length && { points: sized.reduce((sum, c) => sum + c.size, 0) }) };
  });

  // A comet sits outside the outermost ring, just before the first ticket it holds up, and clear of other comets.
  const held = (o) => view.cards.filter((c) => c.blockedBy.includes(o.key)).map((c) => c.key);
  const wanted = view.outside.map((o) => {
    const targets = held(o);
    return { key: o.key, targets, open: !isDone(o), angle: targets.length ? angle.get(targets[0]) - COMET_LEAD : SEAM.at + SEAM.width };
  }).sort((a, b) => a.angle - b.angle || a.key.localeCompare(b.key, undefined, { numeric: true }));
  const apart = Math.min(COMET_APART, 360 / Math.max(1, wanted.length));
  const cometAngles = spread(wanted.map((c) => c.angle), apart, -Infinity, Infinity);
  const comets = {};
  wanted.forEach((c, i) => (comets[c.key] = { orbit: ORBIT.comets, angle: cometAngles[i], targets: c.targets, open: c.open }));

  const outsideDone = new Map(view.outside.map((o) => [o.key, isDone(o)]));
  const doneCards = new Set(view.cards.filter((c) => c.state === "done").map((c) => c.key));
  const edges = view.cards.flatMap((c) => c.blockedBy.filter((k) => planets[k] || comets[k]).map((from) => {
    const outside = outsideDone.has(from);
    return {
      from,
      to: c.key,
      critical: follows(view.criticalPath, from, c.key),
      heaviest: follows(view.heaviestPath, from, c.key),
      outside,
      fed: outside ? outsideDone.get(from) : doneCards.has(from),
      holding: outside && !outsideDone.get(from),
    };
  }));

  return { size: ORBIT.size, sun: ORBIT.sun, rings, sectors, planets, comets, edges, spiral: view.criticalPath.filter((k) => planets[k]) };
}

/** Where a planet or a comet is once the rings have drifted for `ms`. Comets don't drift. */
export function where(laid, key, ms = 0) {
  const planet = laid.planets[key];
  const body = planet ?? laid.comets[key];
  if (!body) return null;
  const angle = body.angle + (planet ? turn(planet.wave, ms) : 0);
  return { ...polar(body.orbit, angle), angle, orbit: body.orbit };
}

/** A link between two points, bowed toward the sun as an orbit would carry it. */
export function link(p, q) {
  const bow = 0.8;
  return `M${n1(p.x)} ${n1(p.y)}Q${n1(((p.x + q.x) / 2) * bow)} ${n1(((p.y + q.y) / 2) * bow)},${n1(q.x)} ${n1(q.y)}`;
}

/**
 * The critical path as one smooth line through its planets' points, in order, then on round and into the sun.
 * `points` carry their angle, so the last turn can keep going the way the chart reads.
 */
export function spiral(points, sun = ORBIT.sun) {
  if (!points.length) return "";
  const last = points.at(-1);
  const through = [...points, polar((last.orbit + sun) / 2, last.angle + 16), polar(sun, last.angle + 30)];
  let d = `M${n1(through[0].x)} ${n1(through[0].y)}`;
  for (let i = 0; i < through.length - 1; i++) {
    const p0 = through[i - 1] ?? through[i];
    const p1 = through[i];
    const p2 = through[i + 1];
    const p3 = through[i + 2] ?? p2;
    d += `C${n1(p1.x + (p2.x - p0.x) / 6)} ${n1(p1.y + (p2.y - p0.y) / 6)},${n1(p2.x - (p3.x - p1.x) / 6)} ${n1(p2.y - (p3.y - p1.y) / 6)},${n1(p2.x)} ${n1(p2.y)}`;
  }
  return d;
}

/** The way from one point to another, in degrees: where a comet's tail points. */
export function bearing(from, to) {
  return (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
}

/** A slice of the chart between two radii and two angles: a sector's ground. */
export function wedge(from, to, inner, outer) {
  const a = polar(inner, from);
  const b = polar(outer, from);
  const c = polar(outer, to);
  const d = polar(inner, to);
  const large = to - from > 180 ? 1 : 0;
  return `M${n1(a.x)} ${n1(a.y)}L${n1(b.x)} ${n1(b.y)}A${outer} ${outer} 0 ${large} 1 ${n1(c.x)} ${n1(c.y)}L${n1(d.x)} ${n1(d.y)}A${inner} ${inner} 0 ${large} 0 ${n1(a.x)} ${n1(a.y)}Z`;
}

/** An arc at `r` to set a sector's name along. `flip` runs it the other way, so a name at the foot reads upright. */
export function arc(from, to, r, flip = false) {
  const a = polar(r, flip ? to : from);
  const b = polar(r, flip ? from : to);
  return `M${n1(a.x)} ${n1(a.y)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} ${flip ? 0 : 1} ${n1(b.x)} ${n1(b.y)}`;
}

/** A name's lines, in pixels on screen whatever the zoom: how tall each is, the gap to its planet, and the air beside it. */
export const NAME = { key: 15, title: 14, extra: 13, gap: 3, air: 2 };
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** How tall a name of so many lines is, given how tall each of its lines is. */
export const nameTall = (heights, lines) => heights.slice(0, lines).reduce((sum, tall) => sum + tall, lines ? NAME.gap : 0);

/**
 * How many lines each body's name gets, where the names can't run into a planet or each other: its key, then its
 * title, then the rest. `detail` is how close the chart is ("keys", "titles" or "more"), and `titles` whether the
 * reader asked for titles. A body is `{ key, x, edge, below, box, widths, heights, rank, r, lit }`: where its name
 * is centred and starts, on screen, its disc's box, how wide and tall each of its three lines is (0 for a line it
 * hasn't got), and `lit`: "name" for one that says its name with or without room, "key" for one that says its key.
 * The lit come first, then the lowest rank, then the biggest. Returns `{ lines, squeezed }` by key: `squeezed` is a
 * name written without room.
 */
export function fitNames(bodies, detail, titles = false) {
  const weight = (b) => (b.lit === "name" ? 2 : b.lit === "key" ? 1 : 0);
  const taken = bodies.map((b) => b.box);
  const fitted = new Map();
  for (const b of [...bodies].sort((p, q) => weight(q) - weight(p) || p.rank - q.rank || q.r - p.r)) {
    const boxFor = (lines) => {
      const wide = Math.max(...b.widths.slice(0, lines)) / 2 + NAME.air;
      const tall = nameTall(b.heights, lines);
      return { x0: b.x - wide, x1: b.x + wide, y0: b.below ? b.edge : b.edge - tall, y1: b.below ? b.edge + tall : b.edge };
    };
    const most = detail === "more" ? 3 : detail === "titles" || titles || b.lit === "name" ? 2 : 1;
    const tries = [3, 2, 1].filter((lines) => lines <= most && (lines === 1 || b.widths[lines - 1] > 0));
    const roomFor = tries.find((lines) => taken.every((t) => t === b.box || !overlap(t, boxFor(lines))));
    const lines = roomFor ?? (b.lit === "name" ? tries[0] : b.lit === "key" ? 1 : 0);
    if (lines) taken.push(boxFor(lines));
    fitted.set(b.key, { lines, squeezed: !roomFor });
  }
  return fitted;
}
