// Orbit: the factory god's-eye draws, as a chart of the heavens. Shipping is the sun, each wave a ring with wave 1
// outermost, each group a sector, each ticket a planet as big as its points, the critical path a gold spiral, and
// each blocker outside the factory a comet. factory.js owns the selection, the lighting and the taps; this draws
// the chart, keeps each ticket's own element across updates, and lets the rings drift.
// All data is inserted with textContent: titles come from other people's tickets.
import { arc, bearing, link, ORBIT, orbit as chart, polar, roman, spiral, wedge, where } from "./orbit-layout.js";

const SVG = "http://www.w3.org/2000/svg";
const HALF = ORBIT.size / 2;
const KEY_CHAR = 11; // how wide one character of a key is drawn, in the chart's units
const ROOMY = 14; // up to this many tickets, every planet has room for its whole key and its title
const TITLE_MOST = 22; // a title is cut to this many characters: a chart has no room for a sentence
const STATIONED = new Set(["building", "in-review", "needs-you"]);
const ZOOM_MAX = 3; // a pinch goes in as far as this, and out to the whole chart
const TITLES_FROM = 1.6; // zoomed in this far there's room for every planet's title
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
const cut = (title) => (title.length > TITLE_MOST ? `${title.slice(0, TITLE_MOST - 1).trimEnd()}…` : title);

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

  // ── the zoom: the whole chart in its frame at 1, and closer in, where every planet has room for its title
  let zoom = 1;
  let framedWidth = 0;
  function setZoom(z) {
    zoom = z;
    svg.style.setProperty("--zoom", z.toFixed(4));
    svg.dataset.zoom = z.toFixed(4);
    svg.classList.toggle("close", z >= TITLES_FROM);
    scroller.classList.toggle("zoomed", z > 1);
  }
  /** What a pinch drives: see pinch.js. A point on the chart is where it falls on the chart's box at a zoom of 1. */
  const camera = {
    scale: () => zoom,
    at(x, y) {
      const r = svg.getBoundingClientRect();
      return { x: (x - r.left) / zoom, y: (y - r.top) / zoom };
    },
    zoom(scale, x, y, point) {
      setZoom(Math.min(ZOOM_MAX, Math.max(1, scale)));
      const r = svg.getBoundingClientRect();
      scroller.scrollLeft += r.left + point.x * zoom - x;
      scroller.scrollTop += r.top + point.y * zoom - y;
    },
    moving() {}, // the chart doesn't ease: nothing to stop
  };
  // Turned or resized: the whole chart again. Not hidden (no width), and not a scrollbar coming (offsetWidth counts it).
  const resizing = new ResizeObserver(() => {
    const width = scroller.offsetWidth;
    if (!width || width === framedWidth) return;
    framedWidth = width;
    setZoom(1);
  });
  resizing.observe(scroller);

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
      const along = s("textPath", null, { href: `#go-name-${i}`, startOffset: "50%" });
      add(along, name, s("tspan", null, { dx: 9 }, plural(sector.count, "ticket")));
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

  function fillPlanet(g, c, planet, { heavy, labels, short }) {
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
    const keyY = below ? reach + 20 : -(reach + 8);
    const labelWide = (short ? c.key.length - projectOf(c.key).length : c.key.length) * KEY_CHAR;
    const open = add(
      s("g", "go-open", { role: "button", tabindex: 0, "aria-label": `Ticket view for ${c.key}`, transform: `translate(${n2(labelWide / 2 + 13)} ${n2(keyY - 6)})` }),
      s("title", null, null, "Ticket view"), s("circle", null, { r: 11 }), s("text", null, { y: 6.5, "text-anchor": "middle" }, "›"),
    );
    add(
      g,
      s("title", null, null, `${c.key}: ${c.title} · ${labels.LINE_LABEL[c.state]}${station}${c.size !== undefined ? ` · ${c.size} pt` : ""}`),
      s("circle", "go-hit", { r: n2(Math.max(reach + 5, 17)) }),
      // Its name and its › are part of it, so the pointer can cross from the planet to the › without letting go.
      s("rect", "go-hit", { x: n2(-labelWide / 2 - 4), y: n2(keyY - 15), width: n2(labelWide + 34), height: 21 }),
      haloed && s("circle", "go-halo", { r: n2(r + 5) }),
      stationed && s("circle", "go-station", { r: n2(reach) }),
      s("circle", "go-body", { r }),
      c.state !== "blocked" && s("circle", "go-shade", { r }),
      // Held: a dark moon slides over it.
      c.state === "held" && s("circle", "go-shadow", { r: n2(r * 0.94), cx: n2(r * 0.52), cy: n2(-r * 0.24) }),
      s("circle", "go-mark", { r: n2(reach + 4.5) }),
      keyLabel(c.key, n2(keyY), short),
      s("text", "go-title", { y: n2(below ? keyY + 15 : keyY - 16), "text-anchor": "middle" }, cut(c.title)),
      open,
    );
  }

  function fillComet(g, o, comet) {
    const state = comet.open ? "held" : "done";
    g.setAttribute("class", `go-planet go-comet s-${state}`);
    g.setAttribute("aria-label", `${o.key}: ${o.title}. Outside the factory, ${comet.open ? "open" : "done"}`);
    const below = lowerHalf(comet.angle);
    const r = comet.open ? 6.5 : 5;
    const tail = add(s("g", "go-tail"), s("path", null, { d: comet.open ? "M0 -6.5L92 0L0 6.5Z" : "M0 -5L58 0L0 5Z" }));
    add(
      g,
      s("title", null, null, `${o.key}: ${o.title} · outside the factory, ${comet.open ? `open, holding up ${comet.targets.join(", ")}` : "done"}`),
      s("circle", "go-hit", { r: 17 }),
      tail,
      s("circle", "go-body", { r }),
      s("circle", "go-core", { r: n2(r * 0.42) }),
      s("circle", "go-mark", { r: r + 5 }),
      keyLabel(o.key, below ? r + 21 : -(r + 9)),
    );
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
      const signature = JSON.stringify([c.state, c.critical, options.heavy.has(c.key), c.station, c.size, c.waitingOn.length, c.title, planet.r, planet.below, options.short]);
      body(c, signature, (g) => fillPlanet(g, c, planet, options));
    }
    for (const o of view.outside) {
      const comet = laid.comets[o.key];
      body(o, JSON.stringify(["outside", comet.open, o.title, comet.targets, lowerHalf(comet.angle)]), (g) => fillComet(g, o, comet));
    }
    for (const [key, g] of nodes) {
      if (seen.has(key)) continue;
      g.remove();
      nodes.delete(key);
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

  /** Shows `view`. `heavy` is the heaviest chain's keys when it isn't the critical path, `region` the wave or station zoomed to. */
  function draw(view, { heavy, region, labels }) {
    laid = chart(view);
    svg.setAttribute("aria-label", `${view.name} as an orbit chart: shipping at the centre, wave 1 on the outer ring`);
    drawGround(view, region);
    // A crowded chart names a planet by its number alone, when every ticket is in the one project, and keeps titles for the lit.
    const roomy = view.cards.length <= ROOMY;
    svg.classList.toggle("crowded", !roomy);
    drawBodies(view, { heavy, labels, short: !roomy && new Set(view.cards.map((c) => projectOf(c.key))).size === 1 });
    drawEdges();
    const sized = view.cards.some((c) => c.size !== undefined);
    caption.textContent = `Wave I is the outer orbit: work falls inward to shipping.${sized ? " A planet is as big as its points." : ""}`;
    place();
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
      cancelAnimationFrame(frame);
    },
  };
}
