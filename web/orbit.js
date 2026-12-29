// Orbit: the factory god's-eye draws, as a chart of the heavens. Shipping is the sun, each wave a ring with wave 1
// outermost, each group a sector, each ticket a planet as big as its points, the critical path a gold spiral, and
// each blocker outside the factory a comet. factory.js owns the selection, the lighting and the taps; this draws
// the chart, keeps each ticket's own element across updates, and lets the rings drift.
// A zoom shows more, not bigger: the chart grows, but a name is always written at one size on screen, so closer in
// there's room for more names, then titles, then each ticket's status and whose move it is.
// All data is inserted with textContent: titles come from other people's tickets.
import { createNavigator, mark } from "./navigator.js";
import { arc, bearing, link, ORBIT, orbit as chart, polar, roman, spiral, wedge, where } from "./orbit-layout.js";

const SVG = "http://www.w3.org/2000/svg";
const HALF = ORBIT.size / 2;
const ROOMY = 14; // up to this many tickets, a planet is named by its whole key
const STATIONED = new Set(["building", "in-review", "needs-you"]);
const ZOOM_MAX = 3; // a pinch goes in at least as far as this, and out to the whole chart
// What a planet's name says comes from how big the chart is on screen, in pixels to one of the chart's units.
const DETAIL = { titlesFrom: 0.7, moreFrom: 1.7, most: 3.2 }; // titles whatever Keys says, then everything; a pinch stops at `most`
/** A name's lines, in pixels on screen whatever the zoom: how far apart, and how wide a character of each is. */
const LINE = { key: 15, title: 14, extra: 13, keyChar: 7.3, titleChar: 5.9, extraChar: 5.5, gap: 3 };
const TITLE_MOST = { titles: 22, more: 40 }; // a title is cut to this many characters: a chart has no room for a sentence
const BODY_LEAST = 4.5; // a planet is never smaller than this on screen, in pixels
const NUMERAL = { r: 10, apart: 23 }; // a ring's numeral on screen, and how far apart two must be to both be written
const NAME_CHAR = 7.4; // how wide a character of a sector's name is on screen
const RECHECK_FRAMES = 24; // how often a drifting chart looks again at which names have room
/** Which names are written first when two would collide: the ones that need someone, then the work in hand. */
const PRIORITY = ["needs-you", "held", "building", "in-review", "ready", "blocked", "done"];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

function s(tag, cls, attrs, text) {
  const e = document.createElementNS(SVG, tag);
  if (cls) e.setAttribute("class", cls);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}
const add = (parent, ...kids) => (parent.append(...kids.filter((k) => k != null && k !== false)), parent);
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const n2 = (v) => v.toFixed(2);
const sameRegion = (a, b) => !!a && !!b && a.type === b.type && a.id === b.id;

const projectOf = (key) => key.slice(0, key.lastIndexOf("-") + 1);
/** A key as its project and its number, so the number can stand out. `short` leaves the project out. */
function keyLabel(key, y, short = false) {
  const project = projectOf(key);
  return add(s("text", "go-key", { y, "text-anchor": "middle" }), !short && s("tspan", null, null, project), key.slice(project.length));
}
const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** The same faint stars every time: a chart doesn't twinkle. */
function stars() {
  const field = s("g", "go-stars", { "aria-hidden": "true" });
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 110; i++) {
    const p = { x: (next() - 0.5) * ORBIT.size, y: (next() - 0.5) * ORBIT.size };
    const r = 0.5 + next() * 1.1;
    const opacity = 0.12 + next() * 0.4;
    if (Math.hypot(p.x, p.y) < ORBIT.limb - 6) add(field, s("circle", null, { cx: n2(p.x), cy: n2(p.y), r: n2(r), opacity: n2(opacity) }));
  }
  return field;
}

const DEFS = `
<radialGradient id="go-shade" cx=".36" cy=".32" r=".78"><stop offset="0" class="go-shade-lit"/><stop offset=".45" class="go-shade-mid"/><stop offset="1" class="go-shade-dark"/></radialGradient>
<radialGradient id="go-glow"><stop offset="0" class="go-glow-in"/><stop offset=".55" class="go-glow-mid"/><stop offset="1" class="go-glow-out"/></radialGradient>
<linearGradient id="go-tail-open"><stop offset="0" class="go-tail-from open"/><stop offset="1" class="go-tail-to open"/></linearGradient>
<linearGradient id="go-tail-done"><stop offset="0" class="go-tail-from"/><stop offset="1" class="go-tail-to"/></linearGradient>`;

/** The chart's key: fixed drawings, so they go in as markup. */
const LEGEND = [
  ["", "Key to the chart"],
  [`<circle class="go-body" cx="13" cy="9" r="7"/><circle class="go-shade" cx="13" cy="9" r="7"/>`, "a ticket, as big as its points", "s-building"],
  [`<circle class="go-body" cx="13" cy="9" r="7"/>`, "blocked: still an outline", "go-planet s-blocked"],
  [`<circle class="go-body" cx="13" cy="9" r="6"/><circle class="go-station" cx="13" cy="9" r="9.5"/>`, "at a station on the line", "go-planet s-in-review"],
  [`<circle class="go-body" cx="13" cy="9" r="7"/><circle class="go-shadow" cx="16.6" cy="7.3" r="6.6"/>`, "held: eclipsed", "s-held"],
  [`<circle class="go-body" cx="13" cy="9" r="7"/>`, "done: settled", "go-planet s-done"],
  [`<path class="go-spiral" d="M1 14C8 14 9 4 25 4"/>`, "the critical path"],
  [`<g class="go-comet s-held" transform="translate(4 9)"><g class="go-tail"><path d="M0 -4L22 0L0 4Z"/></g><circle class="go-body" r="4"/></g>`, "a blocker outside the factory"],
];
function legend() {
  const list = document.createElement("ul");
  list.className = "go-legend";
  list.setAttribute("aria-hidden", "true");
  for (const [drawing, text, cls] of LEGEND) {
    const item = document.createElement("li");
    if (drawing) item.innerHTML = `<svg viewBox="0 0 26 18" width="26" height="18" class="${cls ?? ""}">${drawing}</svg>`;
    item.append(Object.assign(document.createElement("span"), { textContent: text }));
    list.append(item);
  }
  return list;
}

/**
 * Makes an orbit chart. `stage` is what goes on the page; `nodes` holds each ticket's element by key and `edges`
 * each link's by "from>to", for the lighting. `draw` shows a view, `hold` stops the drift while something is under
 * the pointer or selected, and `toggleDrift` is the pause button.
 */
export function createOrbit() {
  const svg = s("svg", "go-sky", { viewBox: `${-HALF} ${-HALF} ${ORBIT.size} ${ORBIT.size}`, role: "group" });
  const defs = s("defs");
  defs.innerHTML = DEFS;
  const ground = s("g", "go-ground");
  const edgeLayer = s("g", "go-edges");
  const track = s("path", "go-spiral-track");
  const gold = s("path", "go-spiral");
  const bodies = s("g", "go-bodies");
  add(svg, defs, stars(), ground, edgeLayer, track, gold, bodies);

  const pause = document.createElement("button");
  pause.type = "button";
  pause.className = "go-pause";
  pause.dataset.act = "drift";
  const caption = document.createElement("p");
  caption.className = "go-caption";
  // The chart's frame: a pinch makes the chart bigger inside it, and then it scrolls.
  const scroller = document.createElement("div");
  scroller.className = "go-scroll";
  scroller.append(svg);
  const stage = document.createElement("div");
  stage.className = "go-stage";
  stage.append(scroller, pause, legend(), caption);

  const nodes = new Map();
  const edges = new Map();
  let laid = null;
  let ms = 0; // how long the rings have drifted
  let last = 0;
  let frame = 0;
  let frames = 0;
  let paused = false;
  let held = false;
  let inView = true; // until the page says otherwise

  // ── the drift
  /** Whether anyone can see the chart: not behind a tool or another view, not scrolled away, not in a tab left behind. */
  const seen = () => inView && document.visibilityState !== "hidden" && (stage.checkVisibility?.() ?? stage.offsetParent !== null);
  /** Whether the keyboard is on a planet, a › or a ring's numeral: it mustn't drift out from under its focus ring. */
  const focused = () => svg.contains(document.activeElement);
  /** "off" under reduced motion, "paused" by the button, "held" while a ticket is lit or focused or the chart is out of sight, otherwise "on". */
  const drift = () => (reduced.matches ? "off" : paused ? "paused" : held || focused() || !seen() ? "held" : "on");

  function place() {
    if (!laid) return;
    const at = (key) => where(laid, key, ms);
    for (const [key, el] of nodes) {
      const p = at(key);
      el.setAttribute("transform", `translate(${n2(p.x)} ${n2(p.y)})`);
      const comet = laid.comets[key];
      const toward = comet?.targets[0] && at(comet.targets[0]);
      if (toward) el.querySelector(".go-tail").setAttribute("transform", `rotate(${n2(bearing(p, toward))})`);
    }
    for (const path of edges.values()) path.setAttribute("d", link(at(path.dataset.from), at(path.dataset.to)));
    const d = spiral(laid.spiral.map(at), laid.sun);
    track.setAttribute("d", d);
    gold.setAttribute("d", d);
  }

  function tick(now) {
    frame = 0;
    if (!stage.isConnected) return;
    if (drift() !== "on") return sync(); // it went out of sight between frames: say so, and wait to be woken
    if (last) ms += Math.min(now - last, 100); // a tab that was away doesn't leap ahead
    last = now;
    place();
    if (++frames % RECHECK_FRAMES === 0) relabel(); // a name that had room can drift into another's
    frame = requestAnimationFrame(tick);
  }

  function sync() {
    const state = drift();
    svg.dataset.drift = state;
    pause.hidden = state === "off";
    pause.textContent = paused ? "Resume drift" : "Pause drift";
    pause.setAttribute("aria-pressed", String(paused));
    if (state !== "on" || frame) return;
    last = 0;
    frame = requestAnimationFrame(tick);
  }
  reduced.addEventListener("change", sync);
  // Nothing redraws a chart nobody is looking at. The page tells it when it's hidden, shown or scrolled back to.
  document.addEventListener("visibilitychange", sync);
  const watching = new IntersectionObserver((entries) => {
    inView = entries.at(-1).isIntersecting;
    sync();
  });
  watching.observe(stage);
  svg.addEventListener("focusin", sync);
  svg.addEventListener("focusout", sync);

  // ── the zoom: the whole chart in its frame at 1, and closer in, where there's room to say more
  let zoom = 1;
  let framedWidth = 0;
  let host = null; // what the last draw was given: the labels, whether Titles is on, and who a move is with
  const about = new Map(); // by key: what a planet's name needs to be set again at another zoom
  /** How many pixels one of the chart's units is on screen. */
  const unit = (z = zoom) => (Math.min(scroller.clientWidth, scroller.clientHeight) * z) / ORBIT.size;
  /** A pinch goes in until the chart is as big as `DETAIL.most` asks, however small its frame. */
  const zoomMost = () => Math.max(ZOOM_MAX, DETAIL.most / (unit(1) || 1));

  function setZoom(z) {
    zoom = z;
    svg.dataset.zoom = z.toFixed(4);
    scroller.classList.toggle("zoomed", z > 1);
    resize();
    relabel();
  }

  /**
   * The chart's box: its frame, and bigger each way by as much as the chart has grown. So any point of the chart can
   * be brought under the fingers, and a wide frame has no more empty sky to pan across than it shows at a zoom of 1.
   */
  function resize() {
    const whole = Math.min(scroller.clientWidth, scroller.clientHeight);
    if (!whole) return;
    const grown = whole * (zoom - 1);
    Object.assign(svg.style, { width: `${scroller.clientWidth + grown}px`, height: `${scroller.clientHeight + grown}px` });
  }

  /** The lines a planet's name can have at this zoom, fullest first: its key, then its title, then the rest. */
  function linesAt(detail, lit) {
    if (detail === "more") return [3, 2, 1];
    return detail === "titles" || host.titles || lit ? [2, 1] : [1];
  }

  /**
   * Sets everything whose size on screen doesn't follow the zoom: each planet's disc and name, the rings' numerals,
   * the sectors' names and the sun. A name is written only where it has room, the tickets that need someone first.
   */
  function relabel() {
    const u = unit();
    if (!laid || !host || !u) return;
    const detail = u >= DETAIL.moreFrom ? "more" : u >= DETAIL.titlesFrom ? "titles" : "keys";
    svg.dataset.detail = detail;
    svg.style.setProperty("--unit", (1 / u).toFixed(4));
    const grown = zoom ** -0.3; // a disc grows with the zoom, but slower than the chart does

    const taken = []; // boxes on screen, in pixels from the chart's centre: every disc, then each name as it's written
    const places = [];
    for (const [key, a] of about) {
      const disc = Math.min(3, Math.max(grown, (BODY_LEAST * zoom ** 0.7) / (a.r * u)));
      const p = where(laid, key, ms);
      const reach = a.reach * disc * u;
      a.disc.setAttribute("transform", `scale(${n2(disc)})`);
      a.label.setAttribute("transform", `translate(0 ${n2((a.below ? 1 : -1) * a.reach * disc)}) scale(${(1 / u).toFixed(4)})`);
      const box = { x0: p.x * u - reach, x1: p.x * u + reach, y0: p.y * u - reach, y1: p.y * u + reach };
      taken.push(box);
      places.push({ key, a, x: p.x * u, edge: a.below ? box.y1 : box.y0, box });
    }
    const lit = (a) => ["me", "selected", "hit"].some((cls) => a.g.classList.contains(cls));
    places.sort((p, q) => lit(q.a) - lit(p.a) || p.a.rank - q.a.rank || q.a.r - p.a.r);
    for (const { a, x, edge, box } of places) {
      const titleMost = TITLE_MOST[detail === "more" ? "more" : "titles"];
      const widths = [a.keyWide, Math.min(a.title.length, titleMost) * LINE.titleChar, Math.max(0, ...a.extra.map((line) => line.length)) * LINE.extraChar];
      const heights = [LINE.key, LINE.title, LINE.extra * a.extra.length];
      const boxFor = (lines) => {
        const wide = Math.max(...widths.slice(0, lines)) / 2 + 2;
        const tall = heights.slice(0, lines).reduce((sum, v) => sum + v, LINE.gap);
        return { x0: x - wide, x1: x + wide, y0: a.below ? edge : edge - tall, y1: a.below ? edge + tall : edge };
      };
      const free = (b) => taken.every((t) => t === box || !overlap(t, b));
      const tries = linesAt(detail, lit(a)).filter((lines) => lines < 3 || a.extra.length);
      const roomFor = tries.find((n) => free(boxFor(n)));
      const lines = roomFor ?? (lit(a) ? tries[0] : 0);
      if (lines) taken.push(boxFor(lines));
      const tall = heights.slice(0, lines).reduce((sum, v) => sum + v, LINE.gap);
      a.cover.setAttribute("y", a.below ? 0 : -tall);
      a.cover.setAttribute("height", tall);
      a.label.dataset.lines = String(lines);
      // A lit planet says its name with or without room: then only the letters answer, not the planets under its box.
      a.label.toggleAttribute("data-squeezed", !roomFor);
      if (a.titleEl && a.titleEl.dataset.most !== String(titleMost)) {
        a.titleEl.dataset.most = String(titleMost);
        a.titleEl.textContent = cut(a.title, titleMost);
      }
    }

    // A ring's numeral keeps its size, so far out only every few rings can have one.
    const rings = laid.rings;
    const apart = rings.length > 1 ? Math.abs(rings[0].r - rings[1].r) * u : Infinity;
    const every = Math.max(1, Math.ceil(NUMERAL.apart / apart));
    for (const numeral of ground.querySelectorAll(".go-wave")) {
      const wave = Number(numeral.dataset.wave);
      const ring = rings[wave - 1];
      numeral.setAttribute("transform", `translate(0 ${-ring.r}) scale(${(NUMERAL.r / (13 * u)).toFixed(4)})`);
      numeral.toggleAttribute("hidden", (wave - 1) % every !== 0 && !numeral.classList.contains("on"));
    }
    // A sector's name is cut to the arc it has, and says how many tickets only where that fits too.
    for (const along of ground.querySelectorAll(".go-name textPath")) {
      const fits = Math.floor((Number(along.dataset.arc) * u) / NAME_CHAR);
      const name = along.dataset.name;
      const count = along.dataset.count;
      const withCount = name.length + count.length + 2 <= fits;
      along.firstChild.textContent = cut(name, Math.max(2, fits));
      along.lastChild.textContent = withCount ? count : "";
    }
    const sun = ground.querySelector(".go-sun");
    if (sun) sun.setAttribute("transform", `scale(${n2(Math.max(grown, Math.min(1.7, 19 / (laid.sun * u))))})`);
  }

  /** Where the chart's middle is on screen. */
  function centre() {
    const r = svg.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  /** What a pinch drives: see pinch.js. A point on the chart is how far it is from the chart's middle at a zoom of 1. */
  const camera = {
    scale: () => zoom,
    at(x, y) {
      const c = centre();
      return { x: (x - c.x) / zoom, y: (y - c.y) / zoom };
    },
    zoom(scale, x, y, point) {
      setZoom(Math.min(zoomMost(), Math.max(1, scale)));
      const c = centre();
      scroller.scrollLeft += c.x + point.x * zoom - x;
      scroller.scrollTop += c.y + point.y * zoom - y;
    },
    moving() {}, // the chart doesn't ease: nothing to stop
  };
  // Turned or resized: the whole chart again. Not hidden (no width), and not a change of height alone, which only
  // changes how big a unit is on screen.
  const resizing = new ResizeObserver(() => {
    const width = scroller.offsetWidth;
    if (!width) return;
    if (width === framedWidth) {
      resize();
      return relabel();
    }
    framedWidth = width;
    setZoom(1);
  });
  resizing.observe(scroller);

  // The whole chart, small, in the frame's corner: where the camera is, once the chart is bigger than its frame.
  const nav = createNavigator(scroller, {
    picture() {
      const r = svg.getBoundingClientRect();
      const side = Math.min(r.width, r.height);
      return { left: r.left + (r.width - side) / 2, top: r.top + (r.height - side) / 2, width: side, height: side };
    },
    watch: [svg],
  });
  stage.append(nav.el);

  function drawMap(view) {
    const dot = (key, cls) => {
      const p = where(laid, key);
      return mark("circle", cls, { cx: n2(p.x), cy: n2(p.y), r: 15 });
    };
    nav.draw({ x: -HALF, y: -HALF, width: ORBIT.size, height: ORBIT.size }, [
      mark("circle", "limb", { r: ORBIT.limb }),
      ...laid.rings.filter((ring) => ring.wave === 1 || ring.wave === laid.rings.length).map((ring) => mark("circle", "ring", { r: ring.r })),
      mark("circle", "sun", { r: laid.sun }),
      ...view.cards.map((c) => dot(c.key, `s-${c.state}${c.critical ? " critical" : ""}`)),
      ...view.outside.map((o) => dot(o.key, `s-${laid.comets[o.key].open ? "held" : "done"}`)),
    ]);
  }

  // ── the chart's ground: the sectors, the rings, the limb and the sun
  function drawGround(view, region) {
    const parts = [];
    const { sectors, rings } = laid;
    sectors.forEach((sector, i) => {
      if (i % 2) parts.push(s("path", "go-sector", { d: wedge(sector.from - 3, sector.to + 3, ORBIT.inner - 30, ORBIT.limb) }));
      const next = sectors[i + 1];
      if (next) {
        const a = polar(ORBIT.inner - 30, (sector.to + next.from) / 2);
        const b = polar(ORBIT.limb, (sector.to + next.from) / 2);
        parts.push(s("line", "go-divide", { x1: n2(a.x), y1: n2(a.y), x2: n2(b.x), y2: n2(b.y) }));
      }
    });
    parts.push(
      s("circle", "go-glow", { r: ORBIT.inner + 40 }),
      s("circle", "go-limb", { r: ORBIT.limb }),
      s("circle", "go-limb", { r: ORBIT.limb + 16 }),
      s("circle", "go-ticks", { r: ORBIT.limb + 5, pathLength: 360 }),
      s("circle", "go-ticks major", { r: ORBIT.limb + 8, pathLength: 360 }),
    );
    sectors.forEach((sector, i) => {
      const name = sector.group || (sectors.length > 1 ? "Ungrouped" : "");
      if (!name) return;
      // A name at the foot of the chart is set the other way round, so it never reads upside down.
      const flip = Math.sin((sector.mid * Math.PI) / 180) > 0.5;
      parts.push(s("path", "go-namepath", { id: `go-name-${i}`, d: arc(sector.from - 3, sector.to + 3, ORBIT.names + (flip ? 11 : 0), flip) }));
      // What the name is, how many tickets it counts and how long its arc is: relabel() cuts it to fit.
      const along = s("textPath", null, {
        href: `#go-name-${i}`, startOffset: "50%", "data-name": name, "data-count": plural(sector.count, "ticket"), "data-arc": n2((ORBIT.names * (sector.to - sector.from + 6) * Math.PI) / 180),
      });
      add(along, s("tspan", null, null, name), s("tspan", "go-count", { dx: 9 }, plural(sector.count, "ticket")));
      parts.push(add(s("text", "go-name", { "text-anchor": "middle" }), along));
    });
    for (const ring of rings) parts.push(s("circle", `go-ring${ring.wave === 1 ? " outer" : ""}`, { r: ring.r }));
    for (const ring of rings) {
      const about = `${plural(ring.count, "ticket")}${ring.points !== undefined ? ` · ${ring.points} pt` : ""}`;
      const label = s("g", `go-wave${sameRegion(region, { type: "wave", id: ring.wave }) ? " on" : ""}`, {
        "data-wave": ring.wave, role: "button", tabindex: 0, transform: `translate(0 ${-ring.r})`, "aria-label": `Wave ${ring.wave}: ${about}`,
      });
      parts.push(add(label, s("title", null, null, `Wave ${ring.wave} · ${about}`), s("circle", null, { r: 13 }), s("text", null, { y: 5, "text-anchor": "middle" }, roman(ring.wave))));
    }

    const done = view.cards.filter((c) => c.state === "done").length;
    const sun = add(s("g", "go-sun"), s("title", null, null, `Shipping: ${done} of ${view.cards.length} done`));
    for (let i = 0; i < 32; i++) {
      const a = polar(laid.sun + 5, i * 11.25);
      const b = polar(laid.sun + (i % 2 ? 13 : 24), i * 11.25);
      add(sun, s("line", null, { x1: n2(a.x), y1: n2(a.y), x2: n2(b.x), y2: n2(b.y) }));
    }
    add(sun, s("circle", null, { r: laid.sun }), s("text", "go-shipped", { y: 2, "text-anchor": "middle" }, `${done}/${view.cards.length}`), s("text", "go-shipping", { y: 15, "text-anchor": "middle" }, "shipped"));
    parts.push(sun);
    ground.replaceChildren(...parts);
  }

  // ── a planet, and a comet
  const lowerHalf = (angle) => Math.sin((angle * Math.PI) / 180) >= 0;

  /** A planet's disc. The page hears its clicks, but a listener of its own tells the browser that a finger on the disc means the disc, not the key beside it. */
  function discGroup() {
    const g = s("g", "go-disc");
    g.addEventListener("click", () => {});
    return g;
  }

  /**
   * A planet's or a comet's name: its key, a link to its ticket where it has one, then the lines `more` gives. It's
   * laid out in pixels, away from the sun when `below`, and relabel() keeps it that size on screen.
   */
  function nameOf(t, { below, short, title, extra = [], open = false, url }) {
    // Each line's baseline: the key nearest the planet, then the title, then the rest, going away from it.
    const keyY = below ? LINE.key - 2 : -(LINE.gap + 2);
    const titleY = keyY + (below ? LINE.title : -LINE.key);
    const extraY = (i) => titleY + (below ? LINE.extra * (i + 1) : -LINE.title - LINE.extra * i);
    const keyWide = (short ? t.key.length - projectOf(t.key).length : t.key.length) * LINE.keyChar;
    const tall = LINE.key + (title ? LINE.title : 0) + LINE.extra * extra.length + LINE.gap;
    const label = s("g", "go-label");
    // Its name and its › are part of it, so the pointer can cross from the planet to the › without letting go.
    const cover = s("rect", "go-hit", { x: n2(-keyWide / 2 - 4), y: below ? 0 : -tall, width: n2(keyWide + (open ? 34 : 8)), height: tall });
    add(label, cover);
    const key = keyLabel(t.key, keyY, short);
    // The key is the way to the ticket itself, and as tall to a pointer as a finger needs.
    const href = url(t.url);
    const hit = s("rect", "go-hit", { x: n2(-keyWide / 2 - 3), y: keyY - 17, width: n2(keyWide + 6), height: 24 });
    add(label, href ? add(s("a", "go-keylink", { href, target: "_blank", rel: "noopener", "aria-label": `${t.key}: open the ticket` }), hit, key) : key);
    const titleEl = title ? s("text", "go-title", { y: titleY, "text-anchor": "middle" }, cut(title, TITLE_MOST.titles)) : null;
    add(label, titleEl, ...extra.map((line, i) => s("text", "go-extra", { y: extraY(i), "text-anchor": "middle" }, line)));
    if (open) {
      add(label, add(
        s("g", "go-open", { role: "button", tabindex: 0, "aria-label": `Ticket view for ${t.key}`, transform: `translate(${n2(keyWide / 2 + 14)} ${keyY - 4})` }),
        s("title", null, null, "Ticket view"), s("circle", null, { r: 9 }), s("text", null, { y: 5, "text-anchor": "middle" }, "›"),
      ));
    }
    return { label, titleEl, keyWide, cover };
  }

  function fillPlanet(g, c, planet, { heavy, labels, short, who, url }) {
    const critical = c.critical;
    const dotted = !critical && heavy.has(c.key);
    g.setAttribute("class", `go-planet s-${c.state}${critical ? " critical" : ""}${dotted ? " heavy" : ""}`);
    const waiting = c.waitingOn.length;
    const station = c.station && c.state !== "held" ? ` · ${c.station}` : "";
    g.setAttribute("aria-label", `${c.key}: ${c.title}. ${labels.LINE_LABEL[c.state]}${waiting ? `, waiting on ${waiting}` : ""}`);
    const r = planet.r;
    const haloed = critical || dotted;
    const stationed = STATIONED.has(c.state);
    const reach = r + (haloed ? 5 : 0) + (stationed ? 4.5 : 0); // how far its rings go
    // Its name goes on the side away from the sun, unless a comet's tail comes in from there.
    const below = planet.below;
    // What it says once there's room: where it is on the line and how big it is, then whose move it is.
    const extra = [
      [`${labels.LINE_LABEL[c.state]}${station}`, c.size !== undefined && `${c.size} pt`, c.frees ? `frees ${c.frees}` : null].filter(Boolean).join(" · "),
      c.move && cut(`${who(c)}: ${c.move.why}`, TITLE_MOST.more),
    ].filter(Boolean);
    const { label, titleEl, keyWide, cover } = nameOf(c, { below, short, title: c.title, extra, open: true, url });
    const disc = add(
      discGroup(),
      s("circle", "go-hit", { r: n2(Math.max(reach + 5, 17)) }),
      haloed && s("circle", "go-halo", { r: n2(r + 5) }),
      stationed && s("circle", "go-station", { r: n2(reach) }),
      s("circle", "go-body", { r }),
      c.state !== "blocked" && s("circle", "go-shade", { r }),
      // Held: a dark moon slides over it.
      c.state === "held" && s("circle", "go-shadow", { r: n2(r * 0.94), cx: n2(r * 0.52), cy: n2(-r * 0.24) }),
      s("circle", "go-mark", { r: n2(reach + 4.5) }),
    );
    add(g, s("title", null, null, `${c.key}: ${c.title} · ${labels.LINE_LABEL[c.state]}${station}${c.size !== undefined ? ` · ${c.size} pt` : ""}`), disc, label);
    const rank = (critical ? 0 : 0.5) + Math.max(0, PRIORITY.indexOf(c.state));
    about.set(c.key, { g, disc, label, cover, titleEl, title: c.title, extra, keyWide, reach, r, below, rank });
  }

  function fillComet(g, o, comet, { url }) {
    const state = comet.open ? "held" : "done";
    g.setAttribute("class", `go-planet go-comet s-${state}`);
    g.setAttribute("aria-label", `${o.key}: ${o.title}. Outside the factory, ${comet.open ? "open" : "done"}`);
    const below = lowerHalf(comet.angle);
    const r = comet.open ? 6.5 : 5;
    const tail = add(s("g", "go-tail"), s("path", null, { d: comet.open ? "M0 -6.5L92 0L0 6.5Z" : "M0 -5L58 0L0 5Z" }));
    const { label, keyWide, cover } = nameOf(o, { below, url });
    const disc = add(discGroup(), s("circle", "go-hit", { r: 17 }), tail, s("circle", "go-body", { r }), s("circle", "go-core", { r: n2(r * 0.42) }), s("circle", "go-mark", { r: r + 5 }));
    add(g, s("title", null, null, `${o.key}: ${o.title} · outside the factory, ${comet.open ? `open, holding up ${comet.targets.join(", ")}` : "done"}`), disc, label);
    about.set(o.key, { g, disc, label, cover, titleEl: null, title: "", extra: [], keyWide, reach: r + 3, r, below, rank: comet.open ? 1.2 : PRIORITY.length });
  }

  function drawBodies(view, options) {
    const seen = new Set();
    const body = (t, signature, fill) => {
      seen.add(t.key);
      let g = nodes.get(t.key);
      if (!g) {
        g = s("g", null, { role: "button", tabindex: 0 });
        g.dataset.key = t.key;
        nodes.set(t.key, g);
        bodies.append(g);
      }
      if (g.dataset.sig === signature) return;
      // What the lighting put on it outlives a redraw.
      const lit = ["me", "up", "down", "selected", "member", "hit"].filter((cls) => g.classList.contains(cls));
      g.replaceChildren();
      fill(g);
      g.classList.add(...lit);
      g.dataset.sig = signature;
    };
    const cometBound = new Set(Object.values(laid.comets).flatMap((comet) => comet.targets));
    for (const c of view.cards) {
      const planet = { ...laid.planets[c.key] };
      planet.below = lowerHalf(planet.angle) !== cometBound.has(c.key);
      const signature = JSON.stringify([c.state, c.critical, options.heavy.has(c.key), c.station, c.size, c.waitingOn.length, c.title, c.url, c.frees, c.move, planet.r, planet.below, options.short]);
      body(c, signature, (g) => fillPlanet(g, c, planet, options));
    }
    for (const o of view.outside) {
      const comet = laid.comets[o.key];
      body(o, JSON.stringify(["outside", comet.open, o.title, o.url, comet.targets, lowerHalf(comet.angle)]), (g) => fillComet(g, o, comet, options));
    }
    for (const [key, g] of nodes) {
      if (seen.has(key)) continue;
      g.remove();
      nodes.delete(key);
      about.delete(key);
    }
  }

  function drawEdges() {
    const seen = new Set();
    for (const e of laid.edges) {
      const id = `${e.from}>${e.to}`;
      seen.add(id);
      let path = edges.get(id);
      if (!path) {
        path = s("path");
        Object.assign(path.dataset, { from: e.from, to: e.to });
        edges.set(id, path);
        edgeLayer.append(path);
      }
      const lit = ["up", "down"].filter((cls) => path.classList.contains(cls));
      const flags = [e.critical && "critical", e.heaviest && !e.critical && "heaviest", e.holding && "holding", e.fed && !e.critical && "fed"].filter(Boolean);
      path.setAttribute("class", ["go-edge", ...flags, ...lit].join(" "));
    }
    for (const [id, path] of edges) {
      if (seen.has(id)) continue;
      path.remove();
      edges.delete(id);
    }
  }

  /**
   * Shows `view`. `heavy` is the heaviest chain's keys when it isn't the critical path, `region` the wave or station
   * zoomed to, `titles` whether Titles is on, `who` names whose move a ticket is and `url` passes only a web address.
   */
  function draw(view, { heavy, region, labels, titles, who, url }) {
    host = { titles };
    laid = chart(view);
    svg.setAttribute("aria-label", `${view.name} as an orbit chart: shipping at the centre, wave 1 on the outer ring`);
    drawGround(view, region);
    // A crowded chart names a planet by its number alone, when every ticket is in the one project.
    const roomy = view.cards.length <= ROOMY;
    drawBodies(view, { heavy, labels, who, url, short: !roomy && new Set(view.cards.map((c) => projectOf(c.key))).size === 1 });
    drawEdges();
    const sized = view.cards.some((c) => c.size !== undefined);
    caption.textContent = `Wave I is the outer orbit: work falls inward to shipping.${sized ? " A planet is as big as its points." : ""}`;
    place();
    relabel();
    drawMap(view);
    sync();
  }

  return {
    stage,
    svg,
    scroller,
    camera,
    nodes,
    edges,
    draw,
    /** Stops the rings while a ticket is under the pointer or selected, so it can't drift out from under it. */
    hold(on) {
      held = !!on;
      relabel(); // what's lit has just changed, and a lit planet says more
      sync();
    },
    toggleDrift() {
      paused = !paused;
      sync();
    },
    destroy() {
      reduced.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      watching.disconnect();
      resizing.disconnect();
      nav.destroy();
      cancelAnimationFrame(frame);
    },
  };
}
