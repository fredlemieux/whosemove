// "Jump to…": one overlay for getting anywhere from the keyboard, or with a tap. Empty, it's a hub: the places
// visited last, the tools and the views. Typing searches tickets, tools and views; ">" first turns it to commands.
// app.js lends it what there is (`host.catalog()`) and asks again on every keystroke and every live update, so what it
// lists is never stale. Everything is written with textContent: titles come from other people's tickets.
import { rank } from "./jump-rank.js";

const SECTIONS = { recent: "Recent", views: "Views", tools: "Tools", tickets: "Tickets", commands: "Commands" };
/** What a search lists, in this order when two sections find something equally good. */
const SEARCHED = ["views", "tools", "tickets"];
const NO_CLICK_MS = 400; // how long a press waits for its click before giving up: dragged off, or on a row that can't open
const TICKETS_SHOWN = 40; // a short query can match hundreds: the best of them are enough to pick from
const ICONS = {
  ticket: '<path d="M2.5 4.5h11v2a1.5 1.5 0 0 0 0 3v2h-11v-2a1.5 1.5 0 0 0 0-3z"/>',
  tool: '<path d="M9 2.5 4.5 9H8l-1 4.5L11.5 7H8z"/>',
  view: '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M2.5 6h11"/>',
  factory: '<path d="M2.5 13.5v-6l3 2v-2l3 2v-2l3 2V2.5h2v11z"/>',
  orbit: '<circle cx="8" cy="8" r="2"/><ellipse cx="8" cy="8" rx="6" ry="2.6" transform="rotate(-25 8 8)"/>',
  command: '<path d="m4 5 3 3-3 3M8.5 11.5h4"/>',
};

const $ = (id) => document.getElementById(id);
const root = $("jump");
const panel = root.querySelector(".jump-box");
const input = $("jump-q");
const list = $("jump-list");
const tally = $("jump-count");
const scopeChip = $("jump-scope");

let host = null; // what app.js lent when it opened: { commandKey(e), catalog() }
let scope = null; // "tools" when opened from the Tools button: only tools, until the chip is cleared
let opener = null; // where the focus goes back to
let shown = []; // the entries on the list, in order
let slots = []; // "section:id" for each of them, to find the lit one again after a redraw
let active = 0; // the one Enter runs
let pressed = false; // a finger or button is down on the list: a redraw now would take the row from under it
let behind = false; // an update came while it was down
let settling = 0; // the timer for a press that makes no click

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function icon(kind) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "jump-icon");
  svg.innerHTML = ICONS[kind] ?? ICONS.view; // fixed shapes, never data
  return svg;
}

/** `text` with the characters at `marks` underlined. */
function marked(cls, text, marks) {
  const out = el("span", cls);
  if (!marks.length) return (out.textContent = text), out;
  const at = new Set(marks);
  let run = "";
  let lit = false;
  const flush = () => run && out.append(lit ? el("mark", null, run) : run);
  // By UTF-16 unit, as rank counts them, so an emoji before a match doesn't move its underline.
  for (let i = 0; i < text.length; i++) {
    if (at.has(i) !== lit) {
      flush();
      run = "";
      lit = !lit;
    }
    run += text[i];
  }
  flush();
  return out;
}

const none = { key: [], label: [] };
const plain = (entries) => entries.map((entry) => ({ entry, marks: none }));

/** What the list shows for what's typed: sections of { entry, marks }, with no empty ones. */
function sections() {
  const all = host.catalog();
  const text = input.value;
  if (text.trimStart().startsWith(">")) return [["commands", rank(text.trimStart().slice(1), all.commands)]];
  if (scope === "tools") return [["tools", rank(text, all.tools)]];
  if (!text.trim()) return [["recent", plain(all.recent)], ["tools", plain(all.tools)], ["views", plain(all.views)]].filter(([name, hits]) => hits.length || name === "recent");
  const found = SEARCHED.map((name) => [name, rank(text, all[name]).slice(0, name === "tickets" ? TICKETS_SHOWN : undefined)]).filter(([, hits]) => hits.length);
  return found.sort((a, b) => b[1][0].score - a[1][0].score);
}

function option(hit, i) {
  const { entry, marks } = hit;
  const o = el("div", `jump-opt${entry.disabled ? " off" : ""}${entry.here ? " here" : ""}`);
  o.id = `jump-opt-${i}`;
  o.setAttribute("role", "option");
  o.setAttribute("aria-selected", "false");
  if (entry.disabled) o.setAttribute("aria-disabled", "true");
  const main = el("span", "jump-main");
  if (entry.key) main.append(marked("jump-key", entry.key, marks.key));
  main.append(marked("jump-label", entry.label, marks.label));
  o.append(icon(entry.icon), main);
  if (entry.hint) o.append(el("span", "jump-hint", entry.hint));
  if (entry.dot) o.append(el("span", `jump-dot ${entry.dot}`));
  if (entry.badge) o.append(el("span", `jump-badge ${entry.badge.tone}`, entry.badge.text));
  o.addEventListener("pointermove", () => i !== active && light(i, false));
  o.addEventListener("click", () => run(i));
  return o;
}

/** Lists what there is for what's typed. `keep` lights the same entry as before, if it's still there, without
 * scrolling; otherwise the first one that can be opened is lit. */
function draw({ keep = false } = {}) {
  if (!host) return;
  const was = keep ? slots[active] : null;
  const groups = sections();
  shown = [];
  slots = [];
  const parts = groups.map(([name, hits]) => {
    const group = el("div", `jump-group g-${name}`);
    group.setAttribute("role", "group");
    const title = el("div", "jump-title", SECTIONS[name]);
    title.id = `jump-title-${name}`;
    group.setAttribute("aria-labelledby", title.id);
    group.append(title);
    if (!hits.length) group.append(el("div", "jump-empty", name === "recent" ? "Places you visit show up here." : "Nothing here."));
    for (const hit of hits) {
      slots.push(`${name}:${hit.entry.id}`);
      group.append(option(hit, shown.push(hit.entry) - 1));
    }
    return group;
  });
  const searching = !!input.value.trim() || scope === "tools";
  if (!shown.length && searching) parts.push(el("div", "jump-none", input.value.trimStart().startsWith(">") ? "No command by that name here." : "Nothing matches that."));
  list.replaceChildren(...parts);
  scopeChip.hidden = scope !== "tools";
  input.placeholder = scope === "tools" ? "Open a tool…" : "Jump to a ticket, tool or view…  > for commands";
  tally.textContent = searching ? `${shown.length} result${shown.length === 1 ? "" : "s"}` : "type > for commands";
  const kept = was == null ? -1 : slots.indexOf(was);
  light(kept >= 0 ? kept : Math.max(0, shown.findIndex((entry) => !entry.disabled)), kept < 0);
}

/** Lights entry `i` as the one Enter runs. */
function light(i, scroll) {
  list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
  active = Math.max(0, i);
  const o = shown.length ? $(`jump-opt-${active}`) : null;
  if (!o) return input.removeAttribute("aria-activedescendant");
  o.setAttribute("aria-selected", "true");
  input.setAttribute("aria-activedescendant", o.id);
  if (scroll) o.scrollIntoView({ block: "nearest" });
}

function step(by) {
  if (!shown.length) return;
  let i = active;
  for (let n = 0; n < shown.length; n++) {
    i = (i + by + shown.length) % shown.length;
    if (!shown[i].disabled) break;
  }
  light(i, true);
}

function run(i) {
  const entry = shown[i];
  if (!entry || entry.disabled) return;
  close();
  entry.run();
}

/** The focusable things inside, for keeping Tab in here. */
const focusables = () => [...panel.querySelectorAll("input, button")].filter((e) => !e.hidden && !e.disabled);

function onKey(e) {
  e.stopPropagation(); // the page under it, and the god's-eye picture, don't see keys meant for this
  if (e.key === "Escape") return e.preventDefault(), close();
  if (e.key === "Tab") {
    const f = focusables();
    const at = f.indexOf(document.activeElement);
    e.preventDefault();
    return f[(at + (e.shiftKey ? -1 : 1) + f.length) % f.length]?.focus();
  }
  if (host.commandKey(e) && e.key.toLowerCase() === "k") return e.preventDefault(), input.select();
  if (e.target !== input) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") return e.preventDefault(), step(e.key === "ArrowDown" ? 1 : -1);
  if (e.key === "Enter") return e.preventDefault(), run(active);
  if (e.key === "Backspace" && !input.value && scope) {
    scope = null;
    draw();
  }
}

const isOpen = () => !root.hidden;

/** Opens it, or with it already open, starts it over: `scope` "tools" lists only the tools. */
function open(lent, { scope: only = null } = {}) {
  host = lent;
  if (!isOpen()) opener = document.activeElement;
  scope = only;
  input.value = "";
  root.hidden = false;
  draw();
  input.focus();
}

/** Closes it and gives the focus back to whatever opened it. */
function close() {
  if (!isOpen()) return;
  root.hidden = true;
  clearTimeout(settling);
  pressed = behind = false;
  if (panel.contains(document.activeElement)) document.activeElement.blur(); // the browser would only drop it at its next frame
  host = null;
  const back = opener;
  opener = null;
  if (back && back !== document.body && back.isConnected && !back.closest("[hidden]")) back.focus({ preventScroll: true });
}

/** Draws it again with what there is now, keeping what's typed and the entry lit; after the tap, if one is under way. */
function refresh() {
  if (!isOpen()) return;
  if (pressed) behind = true;
  else draw({ keep: true });
}

// The click comes after the release: for a mouse at once, for a finger a moment later. Until then the rows stay put.
function letGo() {
  if (!pressed) return;
  clearTimeout(settling);
  settling = setTimeout(settle, NO_CLICK_MS);
}

function settle() {
  clearTimeout(settling);
  if (!pressed) return;
  pressed = false;
  if (!behind) return;
  behind = false;
  refresh();
}

input.addEventListener("input", () => draw());
list.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return; // a right-click's menu can swallow the release
  clearTimeout(settling); // an earlier press's wait mustn't end this one
  pressed = true;
});
document.addEventListener("pointerup", letGo);
document.addEventListener("pointercancel", letGo);
list.addEventListener("click", settle); // bubbled up from the row, once the row's own click has run
root.addEventListener("keydown", onKey);
root.querySelector(".jump-scrim").addEventListener("click", close);
$("jump-close").addEventListener("click", close);
scopeChip.addEventListener("click", () => {
  scope = null;
  draw();
  input.focus();
});
// Focus can't wander out to the page under it: a click on the page goes through the scrim, which closes it.
document.addEventListener("focusin", (e) => {
  if (isOpen() && !panel.contains(e.target)) input.focus();
});

window.jumpTo = { open, close, refresh, isOpen };
