// God's-eye: one factory drawn whole. Waves run left to right, groups are lanes, links are lines, and the gold line
// is the critical path. app.js hands it a FeatureView and the things only the app can do (open a PR, go to an
// address); it draws once, then changes only what a live update changed, so the camera and the selection stay put.
// Orbit (web/orbit.js) is a second picture of the same factory, with the same selection, tiles, line and ticket view.
// All data is inserted with textContent: titles and reasons come from other people's tickets.
import { detailAt, frame, insideAt, keyPad, labelAt, layout, pinchRange, spreadColumn, startScale, walk, ZOOM } from "./factory-layout.js";
import { createNavigator, mark, wirePan } from "./navigator.js";
import { createOrbit } from "./orbit.js";
import { wirePinch } from "./pinch.js";

const CARDS_KEY = "whosemove.cards"; // "keys" or "titles", remembered on this device
const PICTURE_KEY = "whosemove.picture"; // "gods-eye" or "orbit", remembered on this device
const LINE_KEY = "whosemove.line"; // "folded" or "open", remembered on this device
const DOUBLE_TAP_MS = 300;
const PANEL = 320; // the room the region panel takes on the stage's right
const STAGE_FLOOR = 280; // the stage gives way to a short window no further than this: then the page scrolls instead
const VIEW_EDGE = 12; // the room a windowful of stage leaves above and below itself
const SVG = "http://www.w3.org/2000/svg";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const byKey = (a, b) => a.localeCompare(b, undefined, { numeric: true });
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Only web addresses become links: a source's ticket could carry anything. */
const safeUrl = (url) => (/^https?:\/\//i.test(url ?? "") ? url : undefined);

function h(tag, cls, text, attrs) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  return e;
}
const add = (parent, ...kids) => (parent.append(...kids.filter((k) => k != null && k !== false)), parent);

function readTitles() {
  try {
    return localStorage.getItem(CARDS_KEY) !== "keys";
  } catch {
    return true;
  }
}

function readFolded() {
  try {
    return localStorage.getItem(LINE_KEY) === "folded";
  } catch {
    return false;
  }
}

function readPicture() {
  try {
    return localStorage.getItem(PICTURE_KEY) === "orbit" ? "orbit" : "gods-eye";
  } catch {
    return "gods-eye";
  }
}

/** Each state's mark. Fixed drawings, so they go in as markup; the one number is a count. */
function glyph(state, waiting) {
  const open = `<svg viewBox="-10 -10 20 20" width="18" height="18" aria-hidden="true">`;
  const shapes = {
    blocked: `<circle r="8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 2.5"/><text y="3.6" text-anchor="middle">${Number(waiting) || ""}</text>`,
    ready: `<circle r="8.4" fill="currentColor"/><path class="cut" d="M-2.6-4.4 4.6 0-2.6 4.4z"/>`,
    "needs-you": `<rect x="-6" y="-6" width="12" height="12" rx="2" transform="rotate(45)" fill="currentColor"/>`,
    held: `<path d="M-4-1v-3.6a4 4 0 0 1 8 0V-1" fill="none" stroke="currentColor" stroke-width="2"/><rect x="-6.5" y="-1" width="13" height="9.5" rx="2" fill="currentColor"/>`,
    done: `<circle r="8.4" fill="currentColor"/><path class="cut-line" d="M-4 0l3 3 5-6"/>`,
    "in-review": `<circle r="7.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="13 7"/><circle r="2.6" fill="currentColor"/>`,
    building: `<circle r="7.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle r="3.6" fill="currentColor"/>`,
  };
  return `${open}${shapes[state] ?? shapes.building}</svg>`;
}

/** A key as its project and its number, so the number can stand out: "CHK-" and "12". */
function keyParts(key) {
  const at = key.lastIndexOf("-") + 1;
  return [key.slice(0, at), key.slice(at)];
}

let S = null; // the factory on show: its elements, its view, and what the reader has done to it
let pointer = null; // the kind of pointer last used here: "mouse", "touch" or "pen"
const wired = new WeakSet(); // containers whose taps are already listened for

/** A finger selects first and goes second. Before any pointer has been used, the device's own answer stands in. */
const touchy = () => (pointer ? pointer !== "mouse" : matchMedia("(hover: none)").matches);

// ── the view's own lookups
const card = (key) => S.cards.get(key);
const outsideTicket = (key) => S.outside.get(key);
const stateOf = (key) => card(key)?.state ?? (outsideTicket(key)?.statusCategory === "done" ? "done" : "held");
const who = (c) => (c.move ? (c.move.who === "person" && c.move.name ? c.move.name : S.host.labels.MOVE_WHO[c.move.who]) : "Nobody");
/** Orbit is an Easter egg: offered only when the config turns it on, and drawn only then, whatever this device remembered. */
const orbitOffered = () => !!S.host.orbit;
const inOrbit = () => orbitOffered() && S.picture === "orbit";
/** The picture on show: what it's drawn in, each ticket's element by key, and each link's. */
const picture = () => (inOrbit() ? { root: S.orbit.svg, nodes: S.orbit.nodes, edges: S.orbit.edges } : { root: S.world, nodes: S.nodes, edges: S.edges });
const goLabel = (c) => (c.prs?.[0] ? `PR #${c.prs[0].number}` : c.key);
const points = (cards) => {
  const sized = cards.filter((c) => c.size !== undefined);
  return sized.length ? sized.reduce((sum, c) => sum + c.size, 0) : undefined;
};

function members(region) {
  const cards = S.view.cards;
  if (region.type === "wave") return cards.filter((c) => c.wave === region.id);
  if (region.type === "hold") return cards.filter((c) => c.state === "held");
  return cards.filter((c) => c.station === region.id && c.state !== "held");
}
const sameRegion = (a, b) => !!a && !!b && a.type === b.type && a.id === b.id;
const regionName = (r) => (r.type === "wave" ? `Wave ${r.id}` : r.type === "hold" ? "Hold" : r.id);

// ── going somewhere
/** Goes where a row in Your moves would: the ticket's PR, on the tab that already shows it, or else the ticket. */
function go(key) {
  const c = card(key);
  const pr = c?.prs[0];
  if (pr) return S.host.openPr(pr.number);
  const url = safeUrl((c ?? outsideTicket(key))?.url);
  if (url) window.open(url, "_blank", "noopener");
  else S.host.toast(`${key} has no link`, true);
}

function openTicket(key) {
  if (!card(key)) return go(key); // an outside ticket has no view here: whosemove only links to it
  select(key); // so it's lit, and marked as selected, on the way back out to the picture
  S.host.navigate(S.host.factoryHash(S.name, key));
}

// ── a ticket on the stage
function nodeSignature(t, own) {
  return JSON.stringify(own
    ? [t.state, t.critical, S.heavy.has(t.key), t.station, t.size, t.waitingOn.length, t.title, t.url, extraLines(t), S.project]
    : ["outside", t.statusCategory === "done", t.title, t.url]);
}

const CI_WORDS = { SUCCESS: "CI green", FAILURE: "CI failing", ERROR: "CI failing", PENDING: "CI running", EXPECTED: "CI running" };

/** What a card adds once it's zoomed in close: its status and owner, whose move it is, and its PR and agent. */
function extraLines(c) {
  const lines = [[c.status, c.owner, c.frees ? `frees ${c.frees}` : null].filter(Boolean).join(" · ")];
  if (c.move) lines.push(`${who(c)}: ${c.move.why}`);
  const pr = c.prs[0];
  const agent = c.sessions[0];
  const work = [pr && [`PR #${pr.number}`, CI_WORDS[pr.ci]].filter(Boolean).join(" "), agent && `agent ${agentWords(agent)}`].filter(Boolean);
  if (work.length) lines.push(work.join(" · "));
  return lines.filter(Boolean);
}

function keyChip(key, url) {
  const [project, number] = keyParts(key);
  const link = safeUrl(url);
  // Far out there's only room for the number: the project can go when every ticket here shares it.
  const chip = h(link ? "a" : "span", `ge-key${project === S.project ? " same" : ""}`, null, link ? { href: link, target: "_blank", rel: "noopener", title: `${key}: open the ticket` } : null);
  return add(chip, h("i", null, project), number);
}

function fillNode(el, t, own) {
  const state = own ? t.state : stateOf(t.key);
  el.className = `ge-node s-${state}${own && t.critical ? " critical" : ""}${own && S.heavy.has(t.key) ? " heavy" : ""}${own ? "" : " outside"}`;
  el.title = `${t.key}: ${t.title}`;
  // The card's own button lies under its insides, beside its key and its ›, not around them: a button can't hold buttons.
  const hit = h("button", "ge-hit", null, { type: "button" });
  const inner = h("div", "ge-in");
  el.append(hit); // drawn at the size the zoom asks for, so a card zoomed in shows more, not just bigger
  el.append(inner);
  const row = h("div", "ge-r1");
  const mark = h("span", "ge-glyph");
  mark.innerHTML = glyph(state, own ? t.waitingOn.length : 0);
  add(row, mark, keyChip(t.key, t.url));
  if (own) {
    const waiting = t.waitingOn.length;
    el.dataset.waiting = String(waiting);
    hit.setAttribute("aria-label", `${t.key}: ${t.title}. ${S.host.labels.LINE_LABEL[t.state]}${waiting ? `, waiting on ${waiting}` : ""}`);
    if (waiting && t.state !== "blocked") add(row, h("span", "ge-wait", `+${waiting}`, { title: `waiting on ${plural(waiting, "ticket")}` }));
    if (t.size !== undefined) add(row, h("span", "ge-pts", `${t.size} pt`));
    add(row, h("button", "ge-open", "›", { type: "button", title: "Ticket view", "aria-label": `Ticket view for ${t.key}` }));
    add(inner, row, h("div", "ge-title", t.title), add(h("div", "ge-extra"), ...extraLines(t).map((line) => h("span", null, line))));
    if (t.station || t.state === "held") add(inner, h("span", "ge-station", t.state === "held" ? "Held" : t.station));
  } else {
    hit.setAttribute("aria-label", `${t.key}: ${t.title}. Outside the factory, ${state === "done" ? "done" : "open"}`);
    add(inner, row, h("div", "ge-sub", `outside · ${state === "done" ? "done" : "open"}`));
  }
}

function drawNodes() {
  const { world, nodes, laid } = S;
  const all = [...S.view.cards.map((c) => [c, true]), ...S.view.outside.map((o) => [o, false])];
  const seen = new Set();
  for (const [t, own] of all) {
    const box = laid.nodes[t.key];
    if (!box) continue;
    seen.add(t.key);
    let el = nodes.get(t.key);
    if (!el) {
      el = h("div");
      el.dataset.key = t.key;
      nodes.set(t.key, el);
      world.append(el);
    }
    const signature = nodeSignature(t, own);
    if (el.dataset.sig !== signature) {
      el.replaceChildren();
      fillNode(el, t, own);
      el.dataset.sig = signature;
    }
    Object.assign(el.style, { transform: `translate(${box.x}px,${box.y}px)`, width: `${box.w}px`, height: `${box.h}px` });
  }
  for (const [key, el] of nodes) {
    if (seen.has(key)) continue;
    el.remove();
    nodes.delete(key);
  }
}

function drawEdges() {
  const { edges, edgeLayer, laid } = S;
  const seen = new Set();
  for (const e of laid.edges) {
    const id = `${e.from}>${e.to}`;
    seen.add(id);
    let path = edges.get(id);
    if (!path) {
      path = document.createElementNS(SVG, "path");
      Object.assign(path.dataset, { from: e.from, to: e.to });
      edges.set(id, path);
      edgeLayer.append(path);
    }
    path.setAttribute("d", e.d);
    const flags = [e.critical && "critical", e.heaviest && !e.critical && "heaviest", e.holding && "holding", e.fed && !e.critical && "fed"].filter(Boolean);
    path.setAttribute("class", ["ge-edge", ...flags].join(" "));
  }
  for (const [id, path] of edges) {
    if (seen.has(id)) continue;
    path.remove();
    edges.delete(id);
  }
}

/** The navigator's picture: each lane, and each ticket in its state's colour. */
function drawMap() {
  const { laid, view } = S;
  const lanes = laid.lanes.map((l) => mark("rect", "lane", { x: l.x, y: l.top, width: l.width, height: l.height, rx: 16 }));
  const tickets = [...view.cards, ...view.outside].filter((t) => laid.nodes[t.key]).map((t) => {
    const box = laid.nodes[t.key];
    return mark("rect", `s-${stateOf(t.key)}${t.critical ? " critical" : ""}`, { x: box.x, y: box.y, width: box.w, height: box.h, rx: 11 });
  });
  S.nav.draw(laid, [...lanes, ...tickets]);
}

/** The wave headings, the lanes and the picture's captions: what the tickets sit on. */
function drawDecor() {
  const { laid, view } = S;
  const parts = [];
  if (laid.outsideColumn) parts.push(h("span", "ge-wave", "Outside", { style: `left:${laid.outsideColumn.x + 8}px` }));
  for (const col of laid.columns) {
    const head = h("button", `ge-wave${sameRegion(S.region, { type: "wave", id: col.wave }) ? " on" : ""}`, null, {
      type: "button", "data-wave": col.wave, style: `left:${col.x + 8}px`, title: `Zoom to wave ${col.wave}`,
    });
    // Far out there's only room for the number.
    add(head, h("i", null, "Wave "), String(col.wave), h("small", null, `${plural(col.count, "ticket")}${col.points !== undefined ? ` · ${col.points} pt` : ""}`));
    parts.push(head);
  }
  for (const lane of laid.lanes) {
    const name = lane.group || (laid.lanes.length > 1 ? "Ungrouped" : "");
    const box = h("div", "ge-lane", null, { style: `left:${lane.x}px;top:${lane.top}px;width:${lane.width}px;height:${lane.height}px` });
    const label = h("span", null, name, { title: name || null });
    if (lane.group || laid.lanes.length > 1) add(label, h("em", null, plural(lane.count, "ticket")));
    parts.push(add(box, label));
  }
  const last = laid.nodes[view.criticalPath.at(-1)];
  if (last) parts.push(h("span", "ge-critlabel", "Critical", { style: `left:${last.x + last.w + 9}px;top:${last.y + last.h / 2}px` }));
  S.decor.replaceChildren(...parts);
  S.svg.setAttribute("width", laid.width);
  S.svg.setAttribute("height", laid.height);
}

// ── the camera: Titles starts as wide as the stage allows, Keys with the whole factory in view; a wave or a station
// zooms in, and a pinch (or a trackpad's, or ctrl and the wheel) zooms anywhere from there

function applyScale(scale, pad = 0) {
  const { sizer, world, laid } = S;
  S.scale = scale;
  Object.assign(sizer.style, { width: `${Math.ceil(laid.width * scale) + pad}px`, height: `${Math.ceil(laid.height * scale)}px` });
  Object.assign(world.style, { width: `${laid.width}px`, height: `${laid.height}px`, transform: `scale(${scale.toFixed(4)})` });
  world.style.setProperty("--inside", insideAt(scale).toFixed(4));
  world.style.setProperty("--zoom", scale.toFixed(4));
  world.style.setProperty("--label", labelAt(scale).toFixed(4));
  world.style.setProperty("--key-pad", `${keyPad(scale).toFixed(2)}px`);
  world.dataset.scale = scale.toFixed(4);
  world.dataset.detail = detailAt(scale);
}

/**
 * Sizes the stage and says how tall it came out. It asks for the height the picture would have with nothing in its
 * way, and the view's column gives it what the window has left (factory.css). A window too short to leave it
 * `STAGE_FLOOR` gives it a windowful instead, and the page scrolls down to it.
 */
function stageHeight(asked) {
  const { stage, plate, container } = S;
  const least = (px) => {
    stage.style.minHeight = `${px}px`;
    plate.style.setProperty("--stage-least", `${px}px`);
  };
  stage.style.height = `${asked}px`;
  least(0);
  if (stage.clientHeight < Math.min(asked, STAGE_FLOOR)) least(Math.min(asked, container.clientHeight - 2 * VIEW_EDGE));
  return stage.clientHeight;
}

/**
 * Lays the picture out again with its waves `column` apart: a stage wider than the picture at its start zoom has
 * them spread to fill it, so the cards stay the size the height allows. Zooming leaves the spacing alone; only a
 * stage that changed its size changes it. Gives how far across the picture the stage's middle was, for `fit` to
 * put back, or nothing when the waves are that far apart already.
 */
function respread(column) {
  const { stage, laid, scale } = S;
  if (column === laid.column) return null;
  const middle = (stage.scrollLeft + stage.clientWidth / 2) / (laid.width * scale);
  drawPicture(column);
  applyLight();
  return middle;
}

/** The stage's size as the camera's sums want it. */
const stageSize = () => ({ width: S.stage.clientWidth, height: S.stage.clientHeight });

function fit() {
  const { stage } = S;
  const width = stage.clientWidth;
  if (!width || !S.laid || inOrbit()) return; // the orbit chart fits itself
  // Turned or resized: start again from the start. The width with its border, so only a real resize counts.
  if (S.fitWidth !== stage.offsetWidth) S.zoom = null;
  S.fitWidth = stage.offsetWidth;
  const { natural } = S.laid;
  const height = stageHeight(Math.round(natural.height * startScale({ width, height: Infinity }, natural, S.titles, S.insisted).start));
  const { start, titles } = startScale({ width, height }, natural, S.titles, S.insisted);
  if (titles !== S.asTitles) {
    S.asTitles = titles;
    drawCards();
  }
  const middle = respread(spreadColumn(width, S.laid, start));
  const { laid } = S;
  const box = !S.zoom && S.region ? frame(laid, members(S.region).map((c) => c.key)) : null;
  let scale = S.zoom ?? start;
  let pad = 0;
  if (box) {
    pad = width >= 900 ? PANEL : 0;
    scale = clamp(Math.min((width - pad) / box.w, height / box.h), start, Math.max(start * 2.1, 1.05));
  }
  applyScale(scale, S.region && width >= 900 ? PANEL : 0);
  // A reader zoomed in keeps the part of the picture they were on, though its waves have moved.
  if (S.zoom && middle !== null) stage.scrollLeft = middle * laid.width * scale - width / 2;
  if (box) {
    stage.scrollTo({
      left: (box.x + box.w / 2) * scale - (width - pad) / 2,
      top: (box.y + box.h / 2) * scale - height / 2,
      behavior: reducedMotion() ? "auto" : "smooth",
    });
  }
}

/** Where on the picture a point on the screen is, in the picture's own units. */
function pictureAt(x, y) {
  const r = S.sizer.getBoundingClientRect();
  return { x: (x - r.left) / S.scale, y: (y - r.top) / S.scale };
}

/** Zooms to `scale`, keeping the picture's point `at` under the screen's point (x, y). */
function zoomAt(scale, x, y, at) {
  const { min, max } = pinchRange(stageSize(), S.laid.natural, S.titles, S.insisted);
  const to = clamp(scale, min, max);
  S.zoom = to;
  applyScale(to, S.region && S.stage.clientWidth >= 900 ? PANEL : 0);
  const r = S.sizer.getBoundingClientRect();
  S.stage.scrollLeft += r.left + at.x * to - x;
  S.stage.scrollTop += r.top + at.y * to - y;
}

/** A double tap on the picture's background goes in close, where a card shows everything; another comes back out. */
function zoomToggle(x, y) {
  if (S.zoom && S.zoom >= ZOOM.moreFrom) {
    S.zoom = null;
    return fit();
  }
  zoomAt(Math.max(ZOOM.moreFrom * 1.15, S.scale * 2), x, y, pictureAt(x, y));
}

/** Brings a ticket into view without changing the zoom. */
function reveal(key) {
  const el = picture().nodes.get(key);
  if (!el) return;
  el.scrollIntoView({ block: "nearest", inline: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  el.classList.remove("found");
  void el.offsetWidth; // so the ring plays again
  el.classList.add("found");
}

// ── lighting what a ticket waits on (upstream) and what waits on it (downstream)
function applyLight() {
  const key = S.sel ?? S.hover;
  const lit = !!key && (S.cards.has(key) || S.outside.has(key));
  const { up, down } = lit ? walk(S.view, key) : { up: new Set(), down: new Set() };
  const { root, nodes, edges } = picture();
  root.classList.toggle("lit", lit);
  S.line.classList.toggle("lit", lit);
  for (const [k, el] of nodes) {
    el.classList.toggle("me", lit && k === key);
    el.classList.toggle("up", up.has(k));
    el.classList.toggle("down", down.has(k));
    el.classList.toggle("selected", k === S.sel);
  }
  for (const path of edges.values()) {
    const { from, to } = path.dataset;
    path.classList.toggle("up", lit && up.has(from) && (up.has(to) || to === key));
    path.classList.toggle("down", lit && down.has(to) && (down.has(from) || from === key));
  }
  for (const tok of S.line.querySelectorAll(".ge-tok")) {
    const k = tok.dataset.sel;
    tok.classList.toggle("me", lit && k === key);
    tok.classList.toggle("up", up.has(k));
    tok.classList.toggle("down", down.has(k));
  }
  holdDrift();
  S.orbit.relit();
}

/** The orbit's rings stand still while a ticket is lit, so it can't drift out from under the pointer, and while the chart isn't on show. */
function holdDrift() {
  S.orbit.hold(!inOrbit() || !!(S.sel ?? S.hover) || !S.ticketView.hidden);
}

function select(key) {
  S.sel = key;
  applyLight();
  drawDock();
}

function clearSelection() {
  if (!S.sel) return;
  S.sel = null;
  applyLight();
  drawDock();
}

// ── the HUD: four tiles that answer what to do next
function tile(cls, name, note) {
  const t = h("section", `ge-tile ${cls}`);
  const head = add(h("h5", null, name), note && h("em", null, note));
  return add(t, head);
}

/** The first few of a list as buttons, then how many more there are: a tile has room for only so many. */
function picks(cards, most, each, cls = "") {
  const list = add(h("div", `ge-items ${cls}`.trim()), ...cards.slice(0, most).map(each));
  return cards.length > most ? add(list, h("span", "ge-more", `+${cards.length - most} more`)) : list;
}

/** A ticket's key where it stands for the ticket: a link to its tracker when it has one, and the box around it is the way in. */
function keyLink(key, url) {
  const link = safeUrl(url);
  return link ? h("a", "ge-keylink", key, { href: link, target: "_blank", rel: "noopener", title: `${key}: open the ticket` }) : h("span", "ge-keylink", key);
}

const viewButton = (c) => h("button", "ge-hit", null, { type: "button", "aria-label": `Ticket view for ${c.key}: ${c.title}` });

function pick(c, small, cls = "") {
  const b = h("div", `ge-it s-${c.state} ${cls}`.trim(), null, { "data-sel": c.key, title: `${c.key}: ${c.title}` });
  return add(b, viewButton(c), add(h("b"), keyLink(c.key, c.url)), h("small", null, small));
}

function drawHud() {
  const { view } = S;
  const cards = view.cards;

  const people = cards.filter((c) => c.move?.who === "you" || c.move?.who === "person");
  const whose = tile("who", "Whose move", people.length ? `${plural(people.length, "ticket")} waiting on a person` : "");
  add(whose, people.length
    ? picks(people, 3, (c) => pick(c, `${who(c)} · ${c.move.why}`))
    : h("p", "ge-none", "Nobody: the line is moving on its own."));

  const held = cards.filter((c) => c.state === "held");
  const blocked = cards.filter((c) => c.state === "blocked");
  const away = (n) => blocked.filter((c) => (n < 3 ? c.waitingOn.length === n : c.waitingOn.length >= 3)).length;
  const stuck = tile("stuck", "Stuck", "and why");
  add(stuck, held.length
    ? picks(held, 2, (c) => pick(c, c.move?.why ?? "held", "ge-held"), "ge-heldlist")
    : h("p", "ge-none", "Nothing is held."));
  const buckets = h("p", "ge-blocked");
  add(buckets, h("b", null, String(blocked.length)), " blocked");
  if (blocked.length) add(buckets, ": ", h("b", null, String(away(1))), " one away · ", h("b", null, String(away(2))), " two · ", h("b", null, String(away(3))), " more");
  add(stuck, buckets);

  const ready = cards.filter((c) => c.state === "ready").sort((a, b) => b.frees - a.frees || byKey(a.key, b.key));
  const most = ready[0]?.frees || 1;
  const next = tile("next", "Start next", ready.length ? `${ready.length} ready, ranked by tickets freed` : "");
  add(next, ready.length
    ? picks(ready, 3, (c) => add(pick(c, `frees ${c.frees}`), h("u", null, null, { style: `width:${Math.max(8, (c.frees / most) * 100)}%` })))
    : h("p", "ge-none", "Nothing is ready."));

  const chain = view.criticalPath.map(card).filter(Boolean);
  const pts = points(chain);
  const path = tile("path", "Critical path", "the longest chain, by tickets");
  add(path, add(h("div", "ge-pathbig"), h("span", "ge-pathlen", plural(chain.length, "ticket")), pts !== undefined && h("span", "ge-pathpts", ` · ${pts} pt`)));
  const dots = h("div", "ge-chain");
  chain.forEach((c, i) => add(dots, i > 0 && h("i"), h("button", `s-${c.state}`, null, { type: "button", "data-sel": c.key, title: `${c.key}: ${c.title}`, "aria-label": c.key })));
  const heavy = points(view.heaviestPath.map(card).filter(Boolean));
  if (heavy !== undefined && view.heaviestPath.join() !== view.criticalPath.join()) add(dots, h("small", "ge-heaviest", `heaviest by points: ${heavy} pt`));
  add(path, dots);

  S.hud.replaceChildren(whose, stuck, next, path);
}

// ── the line: its stations as bays, and a Hold bay for what waits on people
function bay(region, name, cards, { gate = false, hold = false } = {}) {
  const b = h("div", `ge-bay${cards.length ? ` has s-${cards[0].state}` : ""}${gate ? " gate" : ""}${hold ? " hold" : ""}${sameRegion(S.region, region) ? " on" : ""}`, null, {
    role: "button", tabindex: "0", title: `Zoom to ${name}`, ...(hold ? { "data-hold": "" } : { "data-bay": name }),
  });
  const head = add(h("span", "ge-bayname"), gate && h("i"), name, h("em", null, cards.length ? String(cards.length) : ""));
  const toks = add(h("span", "ge-toks"), ...cards.map((c) => add(h("span", `ge-tok s-${c.state}`, null, { "data-sel": c.key, title: `${c.key}: ${c.title}` }), viewButton(c), keyLink(c.key, c.url))));
  const foot = !cards.length ? "nothing here yet" : hold ? "waiting on people, outside the line" : gate ? "a human gate" : "";
  return add(b, head, toks, h("small", null, foot));
}

// Its heading folds it to one row of counts, so the picture can have the room. The heading and the bays' box stay
// put while their insides are redrawn, so a heading folded from the keyboard keeps the focus.
function drawLine() {
  const { view, lineHead, bays } = S;
  const regions = [
    { name: "Hold", region: { type: "hold" }, kind: { hold: true } },
    ...view.stations.map((s) => ({ name: s.name, region: { type: "station", id: s.name }, kind: { gate: !!s.gate } })),
  ].map((r) => ({ ...r, cards: members(r.region) }));
  const counts = regions.map((r) => `${r.name} ${r.cards.length}`).join(" · ");
  const upstream = view.counts.blocked;
  lineHead.replaceChildren(h("span", "ge-linename", "The line", { id: "ge-linename" }), h("span", "ge-linesum", counts, { id: "ge-linesum" }),
    h("em", null, `a ticket joins once everything it waits on is done · ${upstream} still upstream, in the picture above`));
  bays.replaceChildren(...regions.map((r) => bay(r.region, r.name, r.cards, r.kind)));
  showFold();
}

function showFold() {
  const { line, lineHead, bays, folded } = S;
  line.classList.toggle("folded", folded);
  lineHead.setAttribute("aria-expanded", String(!folded));
  bays.hidden = folded;
}

/** Folds the line or opens it again. The stage gets or gives back the room, and its resize fits the picture to it. */
function setFolded(folded) {
  S.folded = folded;
  try {
    localStorage.setItem(LINE_KEY, folded ? "folded" : "open");
  } catch { /* private browsing: the choice lasts as long as the page */ }
  showFold();
}

function drawLegend() {
  const { view, host } = S;
  const legend = [h("b", null, plural(view.cards.length, "ticket"))];
  for (const s of host.labels.LINE_STATES) {
    if (!view.counts[s]) continue;
    legend.push(add(h("span", `fcount s-${s}`), h("b", null, String(view.counts[s])), host.labels.LINE_LABEL[s]));
  }
  legend.push(h("span", "ge-lg critical", "critical path"));
  if (S.heavy.size) legend.push(h("span", "ge-lg heaviest", "heaviest by points"));
  legend.push(h("span", "ge-sp"), h("span", "ge-lg up", "what it needs"), h("span", "ge-lg down", "what it frees"));
  S.legend.replaceChildren(...legend);
}

// ── rows, used wherever a ticket is listed by name
function ticketRow(key, right) {
  const c = card(key);
  const t = c ?? outsideTicket(key);
  const state = stateOf(key);
  const row = h("button", `ge-row s-${state}`, null, { type: "button", "data-ticket": key });
  const note = right ?? (c ? S.host.labels.LINE_LABEL[c.state] : `outside · ${state === "done" ? "done" : "open"}`);
  return add(row, h("i"), h("b", null, key), h("span", null, t?.title ?? key), h("em", null, note));
}
const rows = (keys, none, right) => (keys.length ? add(h("div", "ge-rows"), ...keys.map((k) => ticketRow(k, right?.(k)))) : h("p", "ge-none", none));
const eyebrow = (text, cls = "") => h("div", `ge-eye ${cls}`.trim(), text);

// ── Region: a wave or a station, with the rest dimmed and a panel that lists it
function drawRegion() {
  const { region, panel, view } = S;
  const inside = new Set(region ? members(region).map((c) => c.key) : []);
  const { root, nodes } = picture();
  root.classList.toggle("dim", !!region);
  for (const [k, el] of nodes) el.classList.toggle("member", inside.has(k));
  panel.classList.toggle("on", !!region);
  S.plate.classList.toggle("paneled", !!region);
  if (!region) return panel.replaceChildren();
  const ms = members(region);
  const parts = [h("button", "ge-x", "✕", { type: "button", "data-act": "region-off", "aria-label": "Close" })];
  const pts = points(ms);
  const chips = add(h("div", "fstates"), ...S.host.labels.LINE_STATES.filter((s) => ms.some((c) => c.state === s)).map((s) =>
    add(h("span", `fcount s-${s}`), h("b", null, String(ms.filter((c) => c.state === s).length)), S.host.labels.LINE_LABEL[s])));
  if (region.type === "wave") {
    const top = [...ms].filter((c) => c.frees).sort((a, b) => b.frees - a.frees || byKey(a.key, b.key)).slice(0, 4);
    parts.push(
      eyebrow("Wave · a planning layer, not a batch"),
      add(h("h3", null, regionName(region)), h("small", null, `${plural(ms.length, "ticket")}${pts !== undefined ? ` · ${pts} pt` : ""}`)),
      chips,
      eyebrow("Who holds up the most"),
      rows(top.map((c) => c.key), "These are leaves: nothing waits on them.", (k) => `holds ${card(k).frees}`),
      eyebrow(`All ${ms.length}`),
      rows(ms.map((c) => c.key), "Nothing in this wave."),
    );
  } else {
    const station = view.stations.find((s) => s.name === region.id);
    parts.push(
      eyebrow(region.type === "hold" ? "Off the line" : station?.gate ? "Station · human gate" : "Station"),
      add(h("h3", null, regionName(region)), h("small", null, plural(ms.length, "ticket"))),
      h("p", null, region.type === "hold"
        ? "A ticket a person is holding, or one whose only open blocker is outside the factory, waits here."
        : station?.gate ? "This station waits on a person, not on the factory." : "Tickets whose work has got this far."),
      eyebrow("Here now"),
      rows(ms.map((c) => c.key), "Nothing here yet.", (k) => (region.type === "hold" ? card(k).move?.why : undefined)),
    );
  }
  panel.replaceChildren(...parts);
}

function setRegion(region) {
  S.region = region && !sameRegion(region, S.region) ? region : null;
  S.zoom = null; // the camera frames the region, or the whole factory again
  if (inOrbit()) drawPicture(); // its rings' names say which wave is on
  else drawDecor();
  drawLine();
  drawRegion();
  applyLight();
  drawCrumb();
  fit();
  if (!S.region) S.stage.scrollTo({ left: 0, top: 0 });
}

// ── the dock: the selected ticket, with buttons a finger can hit
function drawDock() {
  const { dock, sel } = S;
  const c = sel && card(sel);
  const o = sel && !c && outsideTicket(sel);
  dock.classList.toggle("on", !!(c || o));
  if (!c && !o) return dock.replaceChildren();
  const t = c ?? o;
  const state = stateOf(t.key);
  const top = add(h("div", "ge-d1"), keyChip(t.key, t.url), h("span", `ge-pill s-${state}`, c ? S.host.labels.LINE_LABEL[c.state] : `outside · ${state === "done" ? "done" : "open"}`));
  const actions = add(h("div", "ge-actions"), h("button", "ge-btn primary", `Open ${c ? goLabel(c) : t.key} ↗`, { type: "button", "data-go": t.key }));
  let meta;
  if (c) {
    meta = [`wave ${c.wave}`, c.size !== undefined && `${c.size} pt`, c.critical && "critical path", `needs ${c.blockedBy.length}`, `frees ${c.frees}`].filter(Boolean).join(" · ");
    add(actions, h("button", "ge-btn", "Ticket view ›", { type: "button", "data-ticket": c.key }));
  } else {
    meta = `Holds up ${S.view.cards.filter((x) => x.blockedBy.includes(t.key)).map((x) => x.key).join(", ")}. It lives outside the factory, so whosemove only links to it.`;
  }
  dock.replaceChildren(top, h("div", "ge-dtitle", t.title), h("div", "ge-dmeta", meta), actions);
}

// ── Ticket: one ticket's way down the line, what it needs and frees, its PRs and agents, and the door out
function prRow(pr) {
  const red = pr.ci === "FAILURE" || pr.ci === "ERROR";
  const ci = pr.ci === "SUCCESS" ? ["done", "CI green"] : red ? ["held", "CI failing"] : ["building", "CI running"];
  const review = pr.draft ? ["blocked", "draft"]
    : pr.reviewDecision === "APPROVED" ? ["done", "approved"]
    : pr.reviewDecision === "CHANGES_REQUESTED" ? ["needs-you", "changes asked for"] : ["in-review", "in review"];
  const row = h("button", "ge-pr", null, { type: "button", "data-pr": pr.number });
  const checks = add(h("span", "ge-checks"), h("span", `ge-check s-${ci[0]}`, ci[1]), h("span", `ge-check s-${review[0]}`, review[1]));
  return add(row, h("b", null, `#${pr.number}`), h("span", null, pr.title), h("span", "ge-out", "↗"), checks);
}

/** What an agent is doing, by the state the app gives it: waiting on you, paused on a usage limit, or else at work. */
function agentWords(s) {
  const is = S.host.agentState(s);
  return is === "paused" ? S.host.pausedWords(s) : is === "waiting" ? "waiting on you" : "at work";
}
/** The colour an agent's row takes for that state. */
const agentTone = (s) => ({ waiting: "needs-you", paused: "paused" })[S.host.agentState(s)] ?? "building";

function agentRow(s, i) {
  const words = agentWords(s);
  return add(h("button", `ge-row ge-agent s-${agentTone(s)}`, null, { type: "button", "data-agent": i }),
    h("i"), h("b", null, "agent"), h("span", null, s.title || s.cwd), h("em", null, words, { title: words }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");

/** How long a session ran, from its first line to its last: "40 min", "2 h 5 min", "3 days". */
function lasted(fromIso, toIso) {
  const minutes = Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000);
  if (!(minutes >= 1)) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return plural(Math.round(minutes / (24 * 60)), "day");
}

/** When a session started, in this device's time: "30 Nov 09:05". */
function startedOn(iso) {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** What a past session did for the ticket: built it, or orchestrated it among other PRs. */
const pastRole = (p) => (p.role === "orchestrated" ? ["Orchestrated", `also ${plural(p.otherPrs, "other PR")}`] : ["Built it", ""]);

function pastRow(p) {
  const [role, also] = pastRole(p);
  return add(h("div", `ge-row ge-past s-${p.role === "orchestrated" ? "in-review" : "done"}`),
    h("i"), h("b", null, role), h("span", null, also), h("em", null, `${startedOn(p.startedAt)} · ${lasted(p.startedAt, p.endedAt)}`));
}

const resumeCommand = (p) => `claude --resume ${p.id}`;

/** A past session's row, with a chip for each running tool that has a page for it, or else a way to resume it by hand. */
function pastSessionRow(p, i) {
  if (S.host.linkTools.session.length) return linked(pastRow(p), "session", i);
  const copy = h("button", "row-chip", "Copy resume", { type: "button", "data-resume": i, "aria-label": `Copy ${resumeCommand(p)}`, title: resumeCommand(p) });
  return add(h("div", "ge-linked"), pastRow(p), add(h("div", "ge-chips"), copy));
}

/** Puts text on the clipboard: through the Clipboard API where the page may use it, else through a selection. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h("textarea", "ge-copy", text);
    document.body.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    return done;
  }
}

async function copyResume(at) {
  const p = card(S.ticket).pastSessions[Number(at)];
  const text = resumeCommand(p);
  const copied = await copyText(text);
  S.host.toast(copied ? `Copied: ${text}` : `Couldn't copy it: ${text}`, !copied);
}

/**
 * A PR's, an agent's or a past session's row, with a chip beside it for each running tool that has a page for it
 * (`link`: "worktree", "agent" or "session"). `at` is its place in the ticket's PRs, agents or past sessions. No tool
 * for it leaves the row alone.
 */
function linked(row, link, at) {
  const tools = S.host.linkTools[link];
  if (!tools.length) return row;
  const chips = tools.map((t) => h("button", "row-chip tool", `${t.name} ${t.show === "tab" ? "›" : "↗"}`, {
    type: "button", "data-link": link, "data-link-tool": t.id, "data-at": at, "aria-label": `Open in ${t.name}`,
  }));
  return add(h("div", "ge-linked"), row, add(h("div", "ge-chips"), ...chips));
}

/** Opens a tool's page for the PR's worktree, the agent or the past session a chip stands for. */
function openLinked(chip) {
  const { link, linkTool, at } = chip.dataset;
  const c = card(S.ticket);
  // The tool can have gone since this chip was drawn: the next update takes the chip away.
  const tool = S.host.linkTools[link].find((t) => t.id === linkTool);
  if (!tool) return S.host.toast("That tool isn't running any more", true);
  if (link === "agent") return S.host.openTool(tool, S.host.agentTarget(c.sessions[Number(at)]));
  if (link === "session") return S.host.openTool(tool, { session: c.pastSessions[Number(at)].id, feature: S.name, ticket: c.key });
  const pr = c.prs[Number(at)];
  S.host.openTool(tool, { pr: pr.number, repo: pr.repo });
}

function stationRail(c) {
  const { stations } = S.view;
  const at = c.state === "done" ? stations.length : stations.findIndex((s) => s.name === c.station);
  const rail = h("div", "ge-rail");
  stations.forEach((s, i) => {
    const stop = h("div", `ge-stop${i < at ? " past" : i === at ? " now" : ""}${s.gate ? " gate" : ""}`);
    add(rail, add(stop, add(h("span", "ge-stopmark"), h("span", null, i < at ? "✓" : String(i + 1))), h("b", null, s.name), h("small", null, s.gate ? "human gate" : "")));
  });
  const where = at < 0 ? "not on the line yet" : c.state === "done" ? "through every station" : `${at + 1} of ${stations.length} stations`;
  return { rail, where };
}

function drawTicket() {
  const { ticket, host } = S;
  const c = ticket ? card(ticket) : undefined;
  const showing = !!c;
  if (showing !== !S.ticketView.hidden) {
    // A hidden scroller forgets where it was: remember the camera on the way in, and put it back on the way out.
    if (showing) S.camera = { left: S.stage.scrollLeft, top: S.stage.scrollTop };
    for (const part of S.main) part.hidden = showing;
    S.ticketView.hidden = !showing;
    if (!showing) {
      fit();
      if (S.camera) S.stage.scrollTo(S.camera);
    }
  }
  holdDrift();
  if (!c) return S.ticketView.replaceChildren();

  const label = host.labels.LINE_LABEL[c.state];
  const t1 = add(h("div", "ge-t1"), keyChip(c.key, c.url), h("span", `ge-pill s-${c.state}`, c.station && c.state !== "held" ? `${label} · ${c.station}` : label), c.critical && h("span", "ge-pill critical", "critical path"));
  const facts = [c.group, `wave ${c.wave}`, c.size !== undefined && `${c.size} pt`, c.status && `its tracker says “${c.status}”`].filter(Boolean).join(" · ");
  const whose = add(h("div", "ge-whose"), h("span", null, "Whose move"), h("b", null, who(c)), h("small", null, c.move?.why ?? "it's done"));
  const head = add(h("div", `ge-thead s-${c.state}`), add(h("div"), t1, h("h3", null, c.title), h("p", null, facts)), whose);

  const { rail, where } = stationRail(c);
  const way = add(h("section", `ge-panel ge-way s-${c.state === "ready" || c.state === "blocked" ? "building" : c.state}`), add(eyebrow("Its way down the line"), h("span", "ge-where", where)), rail);
  const now = add(h("div", "ge-now"), h("b", null, label), c.move ? `${who(c)} · ${c.move.why}` : "Nothing left to do.");
  add(way, now);
  for (const hold of c.holds ?? []) {
    const link = safeUrl(hold.url);
    add(way, add(h("div", "ge-hold"), h("b", null, "Held"), link ? h("a", null, hold.reason, { href: link, target: "_blank", rel: "noopener" }) : hold.reason));
  }

  const needs = add(h("section", "ge-panel ge-needs"), eyebrow(`Needs · ${c.blockedBy.length}`, "up"), rows(c.blockedBy, "Nothing: it can start on its own."));
  const frees = add(h("section", "ge-panel ge-frees"), eyebrow(`Unblocks · ${c.blocks.length} direct, ${c.frees} downstream`, "down"), rows(c.blocks, "Nothing waits on it."));

  const work = add(h("section", "ge-panel ge-work"), eyebrow("PRs and agents"));
  // A PR's worktree, when there is one here, and an agent with a session id each open in any tool that has a page for them.
  const worktree = host.withWorktree.includes(c.key);
  add(work, c.prs.length ? add(h("div", "ge-prs"), ...c.prs.map((pr, i) => (worktree ? linked(prRow(pr), "worktree", i) : prRow(pr)))) : h("p", "ge-none", "No PR yet."));
  const past = c.pastSessions ?? [];
  add(work, c.sessions.length
    ? add(h("div", "ge-rows"), ...c.sessions.map((s, i) => (host.agentTarget(s) ? linked(agentRow(s, i), "agent", i) : agentRow(s, i))))
    : !past.length && h("p", "ge-none", "No agent on it."));
  // The sessions that worked on it before, finished or not: each opens in a tool with a page for it, or resumes by hand.
  if (past.length) add(work, eyebrow("Sessions"), add(h("div", "ge-rows ge-pasts"), ...past.map(pastSessionRow)));

  const doors = host.tools.map((tool) => add(
    h("section", "ge-panel ge-handoff"),
    eyebrow(`Inside this station → ${tool.name}`),
    h("p", null, `whosemove stops at the station door. The session's turns, tool calls and cost are ${tool.name}'s.`),
    h("button", "ge-btn ge-handoff-open", `Open in ${tool.name} ›`, { type: "button", "data-tool": tool.id }),
  ));

  const grid = add(h("div", "ge-tgrid"), add(h("div", "ge-col"), needs, frees), add(h("div", "ge-col"), work, ...doors));
  S.ticketView.className = `ge-ticket s-${c.state}`;
  S.ticketView.replaceChildren(head, way, grid);
}

// ── the head: where you are, a search, and Keys | Titles
function drawCrumb() {
  const { host, name, ticket, region } = S;
  const inTicket = !!(ticket && card(ticket));
  S.back.href = inTicket ? host.factoryHash(name) : host.factoryHash();
  S.back.setAttribute("aria-label", inTicket ? name : "All factories");
  const all = h("a", null, "Factory", { href: host.factoryHash() });
  const parts = [all, h("i", null, "›")];
  if (inTicket) parts.push(h("a", "ge-up", name, { href: host.factoryHash(name) }), h("i", null, "›"), h("b", null, ticket));
  else {
    parts.push(h("b", null, name));
    if (region) parts.push(h("i", null, "›"), h("span", "ge-at", regionName(region)));
  }
  S.crumb.replaceChildren(...parts);
  S.toolbar.hidden = inTicket;
}

function drawNotes() {
  const { host, view } = S;
  if (host.reading) S.crumb.after(S.reading);
  else S.reading.remove();
  const parts = [];
  if (host.error) parts.push(h("div", "ferror", host.error));
  if (view.warnings.length) parts.push(add(h("ul", "fwarn"), ...view.warnings.map((w) => h("li", null, w))));
  S.notes.hidden = !parts.length;
  S.notes.replaceChildren(...parts);
}

function drawCards() {
  for (const b of S.cardsSwitch.querySelectorAll("button")) {
    // God's-eye says what it opened on: a factory too big for titles opens on Keys, whatever this device remembered.
    const on = (b.dataset.cards === "titles") === (inOrbit() ? S.titles : S.asTitles);
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  }
  S.pictureSwitch.hidden = !orbitOffered();
  for (const b of S.pictureSwitch.querySelectorAll("button")) {
    const on = (b.dataset.picture === "orbit") === inOrbit();
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  }
  S.stage.hidden = inOrbit();
  S.orbit.stage.hidden = !inOrbit();
  S.plate.classList.toggle("orbit", inOrbit());
}

function setPicture(to) {
  if (to === S.picture) return;
  S.picture = to;
  try {
    localStorage.setItem(PICTURE_KEY, to);
  } catch { /* private browsing: the choice lasts as long as the page */ }
  drawStage();
  fit();
}

function setTitles(titles) {
  if (titles === (inOrbit() ? S.titles : S.asTitles)) return;
  S.titles = titles;
  S.insisted = titles; // asked for here, so Titles it is, however big the factory
  S.zoom = null; // Keys and Titles each start at their own zoom
  try {
    localStorage.setItem(CARDS_KEY, titles ? "titles" : "keys");
  } catch { /* private browsing: the choice lasts as long as the page */ }
  drawStage();
  const { world } = S;
  world.classList.add("zooming"); // a switch, as it always was, rather than a zoom to watch
  fit();
  requestAnimationFrame(() => requestAnimationFrame(() => world.classList.remove("zooming")));
}

// ── search: `/` jumps to a ticket by its key or its title
function search(text) {
  const q = text.trim().toLowerCase();
  const hits = q ? S.view.cards.filter((c) => c.key.toLowerCase().includes(q) || c.title.toLowerCase().includes(q)) : [];
  const keys = new Set(hits.map((c) => c.key));
  const { root, nodes } = picture();
  root.classList.toggle("searching", !!q);
  for (const [k, el] of nodes) el.classList.toggle("hit", keys.has(k));
  S.orbit.relit();
  S.findCount.textContent = q ? (hits.length ? `${hits.length} · ↵` : "none") : "";
  return hits;
}

function jump() {
  const hit = search(S.find.value)[0];
  if (!hit) return;
  S.find.value = "";
  search("");
  S.find.blur();
  select(hit.key);
  reveal(hit.key);
}

/** One step back out: the ticket, then the region, then the selection, then the factory itself. */
function up() {
  if (S.ticket && card(S.ticket)) return S.host.navigate(S.host.factoryHash(S.name));
  if (S.region) return setRegion(null);
  if (S.sel) return clearSelection();
  S.host.navigate(S.host.factoryHash());
}

// ── taps, hovers and keys
function onClick(e) {
  if (!S || !S.head.isConnected) return;
  const at = (selector) => e.target.closest?.(selector);
  let x;
  // A finger aimed at a planet can land on the key beside it: its first tap selects, whichever it hit.
  if ((x = at("a.go-keylink")?.closest(".go-planet")) && touchy() && S.sel !== x.dataset.key) {
    e.preventDefault();
    return select(x.dataset.key);
  }
  if (at("a.ge-key, a.ge-keylink, a.go-keylink")) return; // a real link: a ticket's key always opens it in its tracker
  if (at(".fback") && !(S.ticket && card(S.ticket)) && S.region) {
    e.preventDefault();
    return setRegion(null);
  }
  if (at('[data-act="line"]')) return setFolded(!S.folded);
  if ((x = at("[data-link]"))) return openLinked(x);
  if ((x = at("[data-resume]"))) return copyResume(x.dataset.resume);
  if ((x = at("[data-cards]"))) return setTitles(x.dataset.cards === "titles");
  if ((x = at("[data-picture]"))) return setPicture(x.dataset.picture);
  if (at('[data-act="drift"]')) return S.orbit.toggleDrift();
  if (at('[data-act="region-off"]')) return setRegion(null);
  if (at(".ge-open, .go-open")) return openTicket(at("[data-key]").dataset.key);
  if ((x = at("[data-ticket]"))) return openTicket(x.dataset.ticket);
  if ((x = at("[data-go]"))) return go(x.dataset.go);
  if ((x = at("[data-pr]"))) return S.host.openPr(Number(x.dataset.pr));
  if ((x = at("[data-agent]"))) return S.host.openAgent(card(S.ticket).sessions[Number(x.dataset.agent)]);
  if ((x = at("[data-tool]"))) {
    // The tool can have gone since this button was drawn: the next update takes the button away.
    const tool = S.host.tools.find((t) => t.id === x.dataset.tool);
    return tool ? S.host.openTool(tool, { feature: S.name, ticket: S.ticket }) : S.host.toast("That tool isn't running any more", true);
  }
  if ((x = at(".ge-it, .ge-tok"))) return openTicket(x.dataset.sel);
  if ((x = at("[data-sel]"))) {
    select(x.dataset.sel);
    return reveal(x.dataset.sel);
  }
  if ((x = at("[data-wave]"))) return setRegion({ type: "wave", id: Number(x.dataset.wave) });
  if (at("[data-hold]")) return setRegion({ type: "hold" });
  if ((x = at("[data-bay]"))) return setRegion({ type: "station", id: x.dataset.bay });
  if ((x = at(".ge-node, .go-planet"))) {
    const key = x.dataset.key;
    // A finger can't hover, so its first tap selects (and lights the ticket's links) and its second goes in.
    if (touchy() && S.sel !== key) return select(key);
    return openTicket(key);
  }
  if (at(".ge-stage")) doubleTap(e);
  if (at(".ge-stage, .go-stage")) clearSelection();
}

/** A second tap on the background soon after the first, near it, zooms. */
function doubleTap(e) {
  const now = performance.now();
  const last = S.lastTap;
  S.lastTap = { at: now, x: e.clientX, y: e.clientY };
  if (!last || now - last.at > DOUBLE_TAP_MS || Math.hypot(e.clientX - last.x, e.clientY - last.y) > 30) return;
  S.lastTap = null;
  zoomToggle(e.clientX, e.clientY);
}

function onHover(e) {
  if (!S || e.pointerType !== "mouse") return;
  const el = e.target.closest?.(".ge-node, .ge-tok, .go-planet");
  const key = e.type === "pointerover" ? el?.dataset.key ?? el?.dataset.sel ?? null : null;
  if (e.type === "pointerout" && (!el || el.contains(e.relatedTarget))) return;
  if (key === S.hover) return;
  S.hover = key;
  applyLight();
}

function onKey(e) {
  if (!S || !S.head.isConnected || S.container.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target === S.find) {
    if (e.key === "Enter") jump();
    if (e.key === "Escape") {
      S.find.value = "";
      search("");
      S.find.blur();
    }
    return;
  }
  if (e.target.matches?.("input, textarea, select")) return;
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".ge-bay, .go-planet, .go-wave, .go-open")) {
    e.preventDefault();
    // A planet is drawn in SVG, which has no click() of its own.
    return e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  if (e.key === "/" && !S.toolbar.hidden) {
    e.preventDefault();
    S.find.focus();
  }
  if (e.key === "Escape" && !document.querySelector(".sheet:not([hidden])")) up();
}

function wire(container) {
  if (wired.has(container)) return;
  wired.add(container);
  container.addEventListener("pointerdown", (e) => (pointer = e.pointerType || "mouse"), true);
  container.addEventListener("click", onClick);
  container.addEventListener("pointerover", onHover);
  container.addEventListener("pointerout", onHover);
  container.addEventListener("input", (e) => S && e.target === S.find && search(S.find.value));
}
document.addEventListener("keydown", onKey);

// ── building it once, then keeping it current
/** Lets go of the factory on show: the app calls it when it puts something else in the picture's place. */
function close() {
  if (!S) return;
  S.resizing.disconnect();
  S.nav.destroy();
  S.orbit.destroy();
  S = null;
}

function mount(container, name) {
  const back = h("a", "fback", "‹");
  const crumb = h("div", "fcrumb");
  const reading = h("span", "freading", "reading…", { role: "status" });
  const find = h("input", null, null, { id: "ge-q", type: "search", placeholder: "Find a ticket", autocomplete: "off", spellcheck: "false", "aria-label": "Find a ticket" });
  const findCount = h("span", "ge-findcount");
  const cardsSwitch = add(h("div", "ge-switch", null, { role: "group", "aria-label": "Card text" }),
    h("button", null, "Keys", { type: "button", "data-cards": "keys" }), h("button", null, "Titles", { type: "button", "data-cards": "titles" }));
  const pictureSwitch = add(h("div", "ge-switch ge-pictures", null, { role: "group", "aria-label": "Picture" }),
    h("button", null, "God's-eye", { type: "button", "data-picture": "gods-eye" }), h("button", null, "Orbit", { type: "button", "data-picture": "orbit" }));
  const toolbar = add(h("div", "ge-toolbar"), add(h("label", "ge-find"), find, findCount, h("kbd", null, "/")), cardsSwitch, pictureSwitch);
  const head = add(h("div", "fhead ge-head"), back, crumb, toolbar);
  const notes = h("div", "ge-notes");
  const hud = h("div", "ge-hud");

  const world = h("div", "ge-world");
  const decor = h("div", "ge-decor");
  const svg = document.createElementNS(SVG, "svg");
  const edgeLayer = document.createElementNS(SVG, "g");
  svg.append(edgeLayer);
  add(world, decor, svg);
  const sizer = add(h("div", "ge-sizer"), world);
  const stage = add(h("div", "ge-stage"), sizer);
  const panel = h("aside", "ge-region");
  const dock = h("div", "ge-dock");
  const orbit = createOrbit();
  // The whole picture, small, in the stage's corner: where the camera is, once the picture is bigger than the stage.
  const nav = createNavigator(stage, {
    picture: () => {
      const at = sizer.getBoundingClientRect();
      return S?.laid && { left: at.left, top: at.top, width: S.laid.width * S.scale, height: S.laid.height * S.scale };
    },
    watch: [sizer],
  });
  const plate = add(h("div", "ge-plate"), stage, orbit.stage, nav.el, panel, dock);
  const lineHead = h("button", "ge-linehead", null, {
    type: "button", "data-act": "line", "aria-controls": "ge-bays", "aria-labelledby": "ge-linename", "aria-describedby": "ge-linesum",
  });
  const bays = h("div", "ge-bays", null, { id: "ge-bays" });
  const line = add(h("div", "ge-line"), lineHead, bays);
  const legend = h("div", "ge-legend");
  const ticketView = h("div", "ge-ticket", null, { hidden: "" });

  container.replaceChildren(head, notes, hud, plate, line, legend, ticketView);
  wire(container);
  close(); // the stage it watched has just been replaced
  const resizing = new ResizeObserver(() => S && S.stage === stage && !plate.hidden && fit());
  S = {
    container, name, head, back, crumb, reading, toolbar, find, findCount, cardsSwitch, pictureSwitch, orbit, notes, hud, plate, stage, sizer, world, decor, svg, edgeLayer, nav, panel, dock, line, lineHead, bays, legend, ticketView,
    main: [hud, plate, line, legend], resizing,
    nodes: new Map(), edges: new Map(), titles: readTitles(), asTitles: readTitles(), folded: readFolded(), insisted: false, picture: readPicture(), sel: null, hover: null, region: null, ticket: null, scale: 1, zoom: null, fitWidth: 0, laid: null, drawn: "", camera: null,
  };
  resizing.observe(stage);
  wirePan(stage);
  wirePan(orbit.scroller);
  const live = () => !!S && S.stage === stage;
  wirePinch(stage, { live, scale: () => S.scale, at: pictureAt, zoom: zoomAt, moving: (on) => world.classList.toggle("zooming", on) });
  wirePinch(orbit.scroller, { live: () => live() && inOrbit(), ...orbit.camera });
}

/** Draws the picture on show. God's-eye keeps its waves as far apart as they were, unless `column` says otherwise. */
function drawPicture(column = S.laid?.column) {
  if (inOrbit()) return S.orbit.draw(S.view, { heavy: S.heavy, region: S.region, labels: S.host.labels, titles: S.titles, who, url: safeUrl });
  S.laid = layout(S.view, { column }); // one card size at every zoom, so zooming never moves a card
  drawDecor();
  drawNodes();
  drawEdges();
  drawMap();
}

/** Lays the factory out again and redraws the picture on show, keeping every ticket's own element. */
function drawStage() {
  drawCards();
  drawPicture();
  drawRegion();
  applyLight();
  search(S.find.value);
}

/**
 * Shows factory `view` in `container`. `host` is what the app lends: where the address points (`ticket`), whether
 * Orbit is offered (`orbit`), whether the factory is being read, its read error, the tools with a ticket page (`tools`),
 * the tools with a page for an agent, a PR's worktree or a past session (`linkTools`), the tickets with a worktree here (`withWorktree`),
 * what a tool is asked for to show an agent (`agentTarget`, nothing when it can't), which state an agent is in
 * (`agentState`) and how a paused one is put in words (`pausedWords`), the app's labels, and its actions.
 * Called on every update: it draws from scratch only when the factory changes.
 */
function render(container, view, host) {
  if (!S || S.container !== container || S.name !== view.name || S.head.parentNode !== container) mount(container, view.name);
  S.host = host;
  S.view = view;
  S.cards = new Map(view.cards.map((c) => [c.key, c]));
  S.outside = new Map(view.outside.map((o) => [o.key, o]));
  const projects = new Set(view.cards.map((c) => keyParts(c.key)[0]));
  S.project = projects.size === 1 ? [...projects][0] : null;
  // The heaviest chain only gets its own marks when it isn't the critical path.
  S.heavy = new Set(view.heaviestPath.join() === view.criticalPath.join() ? [] : view.heaviestPath);
  if (S.sel && !S.cards.has(S.sel) && !S.outside.has(S.sel)) S.sel = null;
  // A live update can take away the station or the wave that was zoomed into: zoom back out to the whole factory.
  const lostRegion = !!S.region && (
    (S.region.type === "station" && !view.stations.some((s) => s.name === S.region.id))
    || (S.region.type === "wave" && !view.cards.some((c) => c.wave === S.region.id)));
  if (lostRegion) S.region = null;
  S.ticket = host.ticket;
  // The ticket the address names is the selected one, so it's still lit on the way back out to the picture.
  const pinned = S.ticket && S.cards.has(S.ticket) && S.sel !== S.ticket;
  if (pinned) S.sel = S.ticket;

  drawCrumb();
  drawNotes();
  const drawn = JSON.stringify([view, host.tools, host.linkTools, host.withWorktree, S.titles, inOrbit()]);
  if (drawn !== S.drawn) {
    // God's-eye is as big as its layout; the orbit chart is always one size.
    const extent = () => (inOrbit() || !S.laid ? "" : [S.laid.width, S.laid.height].join());
    const size = extent();
    drawStage();
    drawHud();
    drawLine();
    drawLegend();
    drawDock();
    applyLight();
    if (lostRegion || size !== extent()) fit();
    if (lostRegion) S.stage.scrollTo({ left: 0, top: 0 });
    S.drawn = drawn;
    S.ticketDrawn = null;
  } else if (pinned) {
    applyLight();
    drawDock();
  }
  if (S.ticketDrawn !== S.ticket) {
    drawTicket();
    S.ticketDrawn = S.ticket;
  }
}

/**
 * What the app's Jump to… can change about the factory on show, or null when none is: which picture it is (`orbit`,
 * null when Orbit isn't offered) and whether the line is folded, with the setters its own buttons use.
 */
function controls() {
  if (!S || !S.head.isConnected || S.container.hidden) return null;
  return { orbit: orbitOffered() ? inOrbit() : null, folded: S.folded, setPicture, setFolded };
}

window.godsEye = { render, close, controls };
window.dispatchEvent(new Event("godseye"));
