// Where everything in a factory's god's-eye picture goes: a column per wave, a lane per group, a column on the left
// for blockers outside the factory, and a path for each link. Pure: it takes a FeatureView and touches no page, so
// the tests import it as it is.

/** A card's size and spacing, room for two lines of title. Keys and Titles both use it: the zoom decides what a card shows. */
export const CARD_SIZE = { width: 186, height: 66, pitch: 76, column: 224, outsideWidth: 150 };

// The camera's sums. What a card shows comes from how big it is on screen: its number alone, its key, its title, then
// everything about it. So Keys must open below `keysBelow`, and Titles at or above it.
export const ZOOM = {
  titlesMin: 0.7, // Titles opens no smaller: below this a title can't be read, so the stage pans instead
  startMax: 1.1, // and no bigger
  keysMax: 0.6, // Keys opens no bigger: the whole factory, a key on each card
  floor: 0.2, // a pinch goes out until the whole factory fits, but no further than this: a number can't be read below it
  most: 2.5, // and in as far as this
  farBelow: 0.32, // smaller than this a card has room for its number and nothing else
  keysBelow: 0.65, // smaller than this a card shows its key alone
  moreFrom: 1.4, // and from this, everything about it
};
const KEY_ON_SCREEN = 0.95; // far out, a card's key is drawn nearly its full size on screen
const INSIDE_MOST = 2.2; // but its insides grow no bigger than this, so the key still fits the card beside its mark
const FAR_INSIDE_MOST = 4.4; // a number on its own has the whole card
const TITLES_SHARE = 0.5; // Titles is for a factory that shows at least this much of itself where a title can be read

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The zoom a factory opens at, on a stage and for a picture each `{ width, height }`. `whole` is the zoom with the
 * whole picture in view, and `titles` whether it opens on Titles: a factory too big to show half of itself where a
 * title can be read opens whole, on Keys, unless the reader `insisted` on Titles by asking for them here.
 */
export function startScale(stage, picture, titles, insisted = false) {
  const whole = clamp(Math.min(stage.width / picture.width, stage.height / picture.height), ZOOM.floor, ZOOM.startMax);
  const share = (side) => Math.min(1, stage[side] / (picture[side] * ZOOM.titlesMin));
  const readable = titles && (insisted || share("width") * share("height") >= TITLES_SHARE);
  return { start: readable ? Math.max(whole, ZOOM.titlesMin) : Math.min(whole, ZOOM.keysMax), whole, titles: readable };
}

/** How far a pinch goes: out to the whole picture, or to the start when that's further out, and in to `ZOOM.most`. */
export function pinchRange(stage, picture, titles, insisted = false) {
  const { start, whole } = startScale(stage, picture, titles, insisted);
  return { min: Math.min(whole, start), max: ZOOM.most };
}

/** What a card shows at a zoom: "far" (its number), "keys", "titles" or "more". */
export const detailAt = (scale) => (scale < ZOOM.farBelow ? "far" : scale < ZOOM.keysBelow ? "keys" : scale >= ZOOM.moreFrom ? "more" : "titles");

/** How much bigger than the picture a card's insides are drawn: a key stays readable far out, and close in the text stops growing so more of it fits. */
export function insideAt(scale) {
  if (scale < ZOOM.farBelow) return Math.min(FAR_INSIDE_MOST, KEY_ON_SCREEN / scale);
  if (scale < ZOOM.keysBelow) return Math.min(INSIDE_MOST, KEY_ON_SCREEN / scale);
  return scale > 1 ? 1 / scale : 1;
}

/** How much bigger than the picture a wave's or a lane's name is drawn, so it can still be read with the whole factory in view. */
const LABEL_ON_SCREEN = 0.8;
const LABEL_MOST = 3.4; // a wave's number still fits the band above the lanes
export const labelAt = (scale) => clamp(LABEL_ON_SCREEN / scale, 1, LABEL_MOST);

const KEY_TARGET = 24; // how tall a key is to click, on screen
const KEY_LINE = 14;
/**
 * The padding above and below a card's key, in the units its insides are drawn in, that makes the key a target
 * `KEY_TARGET` tall on screen: or as tall as the card, far out, where the card is smaller than that.
 */
export function keyPad(scale) {
  const inside = insideAt(scale);
  const tall = Math.min(KEY_TARGET / (scale * inside), CARD_SIZE.height / inside);
  return Math.max(1, (tall - KEY_LINE) / 2);
}

const LEFT = 18;
const LANE_TOP = 40;
const LANE_HEAD = 26;
const LANE_GAP = 12;
const RIGHT = 46;
const LANE_EDGE = 10; // how far a lane that reaches the picture's side keeps from it
const LANE_PAD = 8; // and how far one that doesn't keeps from its first and last cards
/** How far a link keeps from a card it passes. */
const CLEARANCE = 4;
const OUTSIDE_FOOT = 12; // the room under the outside column's last blocker
const SPREAD_MOST = 2; // waves move apart to fill a wide stage, but no further than this many times their own spacing

const byKey = (a, b) => a.localeCompare(b, undefined, { numeric: true });
const isDone = (t) => t.statusCategory === "done";
const waveCount = (view) => Math.max(0, ...view.cards.map((c) => c.wave));

/** The groups in the order the board first meets them. Tickets with no group share one unnamed lane. */
export function groupsOf(view) {
  return [...new Set(view.cards.map((c) => c.group ?? ""))];
}

/** Whether `to` follows `from` on a chain such as the critical path. */
const follows = (chain, from, to) => {
  const i = chain.indexOf(from);
  return i >= 0 && chain[i + 1] === to;
};

/** A point on a cubic curve through four control values. */
const cubic = (p, t) => {
  const u = 1 - t;
  return u * u * u * p[0] + 3 * u * u * t * p[1] + 3 * u * t * t * p[2] + t * t * t * p[3];
};

/**
 * Where a lane as tall as `height` goes: as high as it can without touching a lane already `placed` that shares a
 * wave with it. So a group that is over by wave 5 and one that starts at wave 7 sit side by side, not one under the other.
 */
function shelf(placed, first, last, height) {
  const beside = placed.filter((l) => l.first <= last && first <= l.last);
  const clear = (top) => beside.every((l) => top >= l.top + l.height + LANE_GAP || top + height + LANE_GAP <= l.top);
  return Math.min(...[LANE_TOP, ...beside.map((l) => l.top + l.height + LANE_GAP)].filter(clear));
}

/**
 * Gives each group a lane over the waves it has tickets in, and stacks the lane's cards in their wave's column. A
 * lane with a critical ticket keeps those on one line, its spine, and puts the others above and below; every other
 * card is pulled toward the cards it links to, so links run short.
 */
function placeLanes(view, size) {
  const waves = waveCount(view);
  const own = new Set(view.cards.map((c) => c.key));
  const centre = new Map();
  const lanes = [];
  for (const group of groupsOf(view)) {
    const cards = view.cards.filter((c) => (c.group ?? "") === group);
    const inWave = (w) => cards.filter((c) => c.wave === w);
    const tallest = Math.max(1, ...Array.from({ length: waves }, (_, i) => inWave(i + 1).length));
    const hasCritical = cards.some((c) => c.critical);
    const half = Math.ceil((tallest - 1) / 2);
    const rows = hasCritical ? 2 * half + 1 : tallest;
    const height = LANE_HEAD + rows * size.pitch + 8;
    const first = Math.min(...cards.map((c) => c.wave));
    const last = Math.max(...cards.map((c) => c.wave));
    const y = shelf(lanes, first, last, height);
    const spine = y + LANE_HEAD + (hasCritical ? half * size.pitch : ((rows - 1) * size.pitch) / 2) + size.pitch / 2;
    lanes.push({ group, top: y, height, count: cards.length, spine, half, inWave, first, last });
    for (let w = 1; w <= waves; w++) inWave(w).forEach((c, i, col) => centre.set(c.key, spine + (i - (col.length - 1) / 2) * size.pitch));
  }

  const linked = (c) => [...c.blockedBy, ...c.blocks].filter((k) => own.has(k) && centre.has(k));
  for (let pass = 0; pass < 6; pass++) {
    for (const lane of lanes) {
      for (let w = 1; w <= waves; w++) {
        const column = lane.inWave(w);
        const critical = column.filter((c) => c.critical);
        const rest = column.filter((c) => !c.critical);
        // A card that links to nothing in the factory floats to the top, out of the way.
        const pull = new Map(rest.map((c) => {
          const ks = linked(c);
          return [c.key, ks.length ? ks.reduce((sum, k) => sum + centre.get(k), 0) / ks.length : -Infinity];
        }));
        rest.sort((a, b) => pull.get(a.key) - pull.get(b.key) || byKey(a.key, b.key));
        if (!critical.length) {
          rest.forEach((c, i) => centre.set(c.key, lane.spine + (i - (rest.length - 1) / 2) * size.pitch));
          continue;
        }
        const above = rest.filter((c) => pull.get(c.key) < lane.spine);
        const below = rest.filter((c) => pull.get(c.key) >= lane.spine);
        while (above.length > lane.half) below.unshift(above.pop());
        while (below.length > lane.half) above.push(below.shift());
        above.forEach((c, i) => centre.set(c.key, lane.spine - (above.length - i) * size.pitch));
        below.forEach((c, i) => centre.set(c.key, lane.spine + (i + 1) * size.pitch));
        for (const c of critical) centre.set(c.key, lane.spine);
      }
    }
  }
  const bottom = Math.max(LANE_TOP, ...lanes.map((l) => l.top + l.height)) + 8;
  return { lanes: lanes.map(({ group, top, height, count, first, last }) => ({ group, top, height, count, first, last })), centre, bottom };
}

/**
 * A link from one box's right edge to another's left. One that would run behind the cards in the waves between
 * goes along a clear channel instead; `channels` remembers the ones taken, so two links don't share a line.
 */
function route(from, to, between, channels, bounds) {
  const a = { x: from.x + from.w, y: from.y + from.h / 2 };
  const b = { x: to.x, y: to.y + to.h / 2 };
  const bend = Math.max(34, (b.x - a.x) * 0.45);
  const direct = `M${a.x} ${a.y}C${a.x + bend} ${a.y},${b.x - bend} ${b.y},${b.x} ${b.y}`;
  if (!between.length) return direct;
  const xs = [a.x, a.x + bend, b.x - bend, b.x];
  const ys = [a.y, a.y, b.y, b.y];
  const hits = (x, y) => between.some((n) => x > n.x - CLEARANCE && x < n.x + n.w + CLEARANCE && y > n.y - CLEARANCE && y < n.y + n.h + CLEARANCE);
  let clear = true;
  for (let i = 1; i < 48 && clear; i++) clear = !hits(cubic(xs, i / 48), cubic(ys, i / 48));
  if (clear) return direct;

  const x1 = Math.min(...between.map((n) => n.x)) - 9;
  const x2 = Math.max(...between.map((n) => n.x + n.w)) + 9;
  let best;
  for (let y = bounds.top; y <= bounds.bottom; y++) {
    if (between.some((n) => y > n.y - 2.5 && y < n.y + n.h + 2.5)) continue;
    const taken = channels.some((c) => Math.abs(c.y - y) < 3 && c.x1 < x2 && x1 < c.x2);
    const cost = Math.abs(y - a.y) + Math.abs(y - b.y) + (taken ? 400 : 0);
    if (!best || cost < best.cost) best = { y, cost };
  }
  if (!best) return direct;
  channels.push({ y: best.y, x1, x2 });
  const c = 24;
  return `M${a.x} ${a.y}C${a.x + c} ${a.y},${x1 - c} ${best.y},${x1} ${best.y}H${x2}C${x2 + c} ${best.y},${b.x - c} ${b.y},${b.x} ${b.y}`;
}

/**
 * How far apart a picture's waves go so that, drawn at `scale`, it is as wide as a stage `stageWidth` across: the
 * cards keep their size and the room between the waves grows. `laid` is the picture as it is laid out now. A
 * picture already as wide as the stage keeps its own spacing, and no wave goes further than `SPREAD_MOST` of them.
 */
export function spreadColumn(stageWidth, laid, scale) {
  const gaps = laid.columns.length - 1;
  if (gaps < 1) return CARD_SIZE.column;
  const spare = Math.floor(stageWidth / scale) - laid.natural.width;
  return clamp(CARD_SIZE.column + spare / gaps, CARD_SIZE.column, CARD_SIZE.column * SPREAD_MOST);
}

/**
 * Lays a factory out. Gives the picture's size, a column per wave (and one for
 * outside blockers, when there are any), a lane per group over the waves it spans, a box per ticket by key, and a path per link.
 * `column` is how far apart the waves are, when a wide stage spreads them (`spreadColumn`); `natural` is the
 * picture's size at their own spacing, which is what the camera fits to the stage.
 */
export function layout(view, { column = CARD_SIZE.column } = {}) {
  const size = { ...CARD_SIZE, column };
  const waves = waveCount(view);
  const hasOutside = view.outside.length > 0;
  const firstX = LEFT + (hasOutside ? size.outsideWidth + 38 : 10);
  const columnX = (wave) => firstX + Math.round((wave - 1) * size.column);
  const widthAt = (pitch) => firstX + Math.round((Math.max(waves, 1) - 1) * pitch) + size.width + RIGHT;
  const width = widthAt(size.column);

  const placed = placeLanes(view, size);
  const { centre, bottom } = placed;
  // A lane runs from its first wave to its last; one that starts at wave 1 takes in the outside column, as the picture's edge does.
  const lanes = placed.lanes.map(({ first, last, ...lane }) => {
    const x = first === 1 ? LANE_EDGE : columnX(first) - LANE_PAD;
    const right = last === Math.max(waves, 1) ? width - LANE_EDGE + 4 : columnX(last) + size.width + LANE_PAD;
    return { ...lane, x, width: right - x };
  });

  const nodes = {};
  for (const c of view.cards) nodes[c.key] = { x: columnX(c.wave), y: centre.get(c.key) - size.height / 2, w: size.width, h: size.height, outside: false };
  // An outside blocker sits beside the first ticket it holds up, or below whichever blockers already stand there.
  const taken = [];
  for (const o of view.outside) {
    const first = view.cards.find((c) => c.blockedBy.includes(o.key));
    let y = first ? nodes[first.key].y : LANE_TOP + LANE_HEAD;
    for (let near; (near = taken.find((t) => Math.abs(t - y) < size.pitch)) !== undefined;) y = near + size.pitch;
    taken.push(y);
    nodes[o.key] = { x: LEFT, y, w: size.outsideWidth, h: size.height, outside: true };
  }
  // The lanes set the picture's height, unless the outside column runs on below them.
  const height = Math.max(bottom, LANE_TOP + size.pitch, ...taken.map((y) => y + size.height + OUTSIDE_FOOT));

  const columns = Array.from({ length: waves }, (_, i) => {
    const cards = view.cards.filter((c) => c.wave === i + 1);
    const sized = cards.filter((c) => c.size !== undefined);
    return { wave: i + 1, x: columnX(i + 1), count: cards.length, ...(sized.length && { points: sized.reduce((sum, c) => sum + c.size, 0) }) };
  });

  const waveOf = new Map(view.cards.map((c) => [c.key, c.wave]));
  const outsideDone = new Map(view.outside.map((o) => [o.key, isDone(o)]));
  const doneCards = new Set(view.cards.filter((c) => c.state === "done").map((c) => c.key));
  const links = view.cards.flatMap((c) => c.blockedBy.filter((k) => nodes[k]).map((k) => ({ from: k, to: c.key })));
  const span = (l) => waveOf.get(l.to) - (waveOf.get(l.from) ?? 0);
  const channels = [];
  const bounds = { top: LANE_TOP + 4, bottom: height - 8 };
  const edges = [...links].sort((p, q) => span(p) - span(q) || byKey(p.from, q.from) || byKey(p.to, q.to)).map(({ from, to }) => {
    const critical = follows(view.criticalPath, from, to);
    const fromWave = waveOf.get(from) ?? 0;
    // The critical path is drawn straight: it's the picture's spine, and its cards share a line.
    const between = critical ? [] : view.cards.filter((c) => c.wave > fromWave && c.wave < waveOf.get(to)).map((c) => nodes[c.key]);
    const outside = outsideDone.has(from);
    return {
      from,
      to,
      d: route(nodes[from], nodes[to], between, channels, bounds),
      critical,
      heaviest: follows(view.heaviestPath, from, to),
      outside,
      // What the blocker's side of the link says: it has delivered, or it's an outside ticket still holding this one.
      fed: outside ? outsideDone.get(from) : doneCards.has(from),
      holding: outside && !outsideDone.get(from),
    };
  });

  return { width, height, natural: { width: widthAt(CARD_SIZE.column), height }, size, columns, outsideColumn: hasOutside ? { x: LEFT, width: size.outsideWidth } : null, lanes, nodes, edges };
}

/**
 * Everything a ticket waits on, however far upstream, and everything that waits on it, however far downstream.
 * `key` may be an outside blocker: nothing is upstream of it here.
 */
export function walk(view, key) {
  const cards = new Map(view.cards.map((c) => [c.key, c]));
  const blocks = new Map();
  for (const c of view.cards) for (const b of c.blockedBy) blocks.set(b, [...(blocks.get(b) ?? []), c.key]);
  const reach = (next) => {
    const seen = new Set();
    const visit = (k) => {
      for (const n of next(k)) {
        if (seen.has(n) || n === key) continue;
        seen.add(n);
        visit(n);
      }
    };
    visit(key);
    return seen;
  };
  return { up: reach((k) => cards.get(k)?.blockedBy ?? []), down: reach((k) => blocks.get(k) ?? []) };
}

/** The box around some tickets, with room to breathe: what the camera frames for a wave or a station. */
export function frame(laid, keys) {
  const boxes = keys.map((k) => laid.nodes[k]).filter(Boolean);
  if (!boxes.length) return null;
  const x0 = Math.min(...boxes.map((b) => b.x)) - 70;
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)) + 70;
  const y0 = Math.min(...boxes.map((b) => b.y)) - 60;
  const y1 = Math.max(...boxes.map((b) => b.y + b.h)) + 40;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
