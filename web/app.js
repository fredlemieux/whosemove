// whosemove dashboard: renders `work serve` state, taps call its API.
// All data is inserted with textContent: titles and questions come from other people's PRs and tabs.
"use strict";

const BADGE = {
  review: "REVIEW", "review-approved": "REVIEW+", "review-blocked": "REVIEW ⏸", changes: "CHANGES",
  "bot-changes": "BOT", ci: "CI", agent: "AGENT", merge: "MERGE", stale: "STALE", waiting: "WAITING", retarget: "RETARGET", conflicts: "CONFLICTS",
};

// ── token: arrives once in the URL fragment (never sent to the server), then lives in localStorage
// Only the token is taken out of the address: a link can pair and open a factory at once (#token=…&factory=…).
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
if (hashToken) {
  localStorage.setItem("work-token", hashToken);
  const rest = location.hash.slice(1).split("&").filter((p) => !p.startsWith("token=")).join("&");
  history.replaceState(null, "", location.pathname + location.search + (rest ? `#${rest}` : ""));
}
const token = localStorage.getItem("work-token");

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// On this computer a tool is loaded straight from its own address; elsewhere only through the server's pass-through.
const LOCAL = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);

let state = null;
let toolView = null; // id of the tool shown under the header, or null for the dashboard
let openSession = null; // id of the session shown in the inbox
let screenTimer = null;
let filter = null; // the counter tapped: { label, kinds } narrows Needs, { label, prs } narrows Your PRs

// ── addresses: #factory is the overview, #factory=<name> one factory, &ticket=<KEY> one of its cards. No hash is Your moves.
function readRoute() {
  const p = new URLSearchParams(location.hash.slice(1));
  return p.has("factory") ? { factory: p.get("factory"), ticket: p.get("ticket") } : { factory: null, ticket: null };
}
const factoryHash = (name, ticket) => `#factory${name ? `=${encodeURIComponent(name)}` : ""}${name && ticket ? `&ticket=${encodeURIComponent(ticket)}` : ""}`;
let route = readRoute();
const factories = () => state?.snapshot.features ?? [];
// Factory mode needs a factory: with none configured the address is ignored and the page is Your moves.
// A factory the focus hides still opens, to say where it went.
const inFactory = () => route.factory !== null && (factories().length > 0 || !!state?.focus?.hiddenFactories.length);

// The server's reply and its HTTP status, for a caller that treats one kind of failure differently.
async function request(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) showPair();
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  return { status: res.status, data };
}

const api = async (path, body) => (await request(path, body)).data;

let toastTimer;
function toast(text, bad = false) {
  const t = $("toast");
  t.textContent = text;
  t.className = bad ? "toast bad" : "toast";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), bad ? 5000 : 2200);
}

function describe(r) {
  if (!r || !r.ok) return [r?.error ?? "Failed", true];
  switch (r.action) {
    case "open-url": return [r.note ?? "Opened on your Mac", !!r.note];
    case "focus-session": return ["Brought the session forward on your Mac", false];
    case "open-app": return [`Opened in ${r.app} on your Mac`, false];
    case "open-worktree": return ["Opened the worktree on your Mac", false];
    case "launch-session": return [`Started an agent for ${r.itemKey}`, false];
    case "cd": return [`Nothing to open: cd ${r.dir}`, false];
    default: return [r.reason ?? "Done", false];
  }
}

async function go(target, session = false, fresh = false) {
  toast(fresh ? "Starting a new agent…" : session ? "Finding its agent…" : "Opening…");
  const [msg, bad] = describe(await api("/api/go", { target, session, ...(fresh && { new: true }) }));
  toast(msg, bad);
}

const sessionId = (s) => s.surfaceId ?? (s.workspaceRef || s.hookSessionId || "");
/** What a tool is asked for to show an agent: only an agent with its own session id has a page in one. */
const agentTarget = (s) => (s.hookSessionId ? { agent: sessionId(s) } : undefined);
const hasWorktree = (itemKey) => !!state.snapshot.items.find((i) => i.key === itemKey)?.worktrees.length;

async function openPr(number) {
  toast("Opening…");
  const r = await api("/api/open", { pr: number });
  toast(r.ok ? r.note ?? `Opened #${number}` : r.error ?? "Couldn't open it", !r.ok || !!r.note);
}

const prNumber = (url) => Number(url?.match(/\/pull\/(\d+)/)?.[1]) || undefined;

// What a tap on a need does, by the server's rule: `work go` acts on the first need for that PR (or ticket).
function destination(n) {
  const first = state.snapshot.needs.find((x) => (n.links?.pr ? x.links?.pr === n.links.pr : x.itemKey === n.itemKey)) ?? n;
  const t = first.target.type;
  return t === "url" ? (first.links?.pr ? "→ PR" : "→ link") : t === "workspace" ? "→ agent" : "→ worktree";
}

// Every agent on an item except ones in an archived app workspace, most needing you first: waiting, then working,
// then idle, then by when their state last changed. The server ranks them the same way. An agent in a plain terminal
// counts too, so a duplicate there still shows, even though it can only be named, not opened.
const agentRank = (s) => (s.waiting ? 2 : s.state === "working" ? 1 : 0);
function agentsOn(itemKey) {
  const ss = state.snapshot.items.find((i) => i.key === itemKey)?.sessions ?? [];
  const at = (s) => (s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0);
  return ss.filter((s) => !s.app?.archived).sort((a, b) => agentRank(b) - agentRank(a) || at(b) - at(a));
}

// Whether `work go -s` can go to this agent: it's in a cmux workspace or an app's live workspace.
const canOpen = (s) => !!(s.workspaceRef || (s.app && !s.app.archived));

// "Agent", or "Agent ×2" when there's more than one, so a duplicate is visible without tapping.
const agentLabel = (agents, base = "Agent") => (agents.length > 1 ? `${base} ×${agents.length}` : base);

// When a limit resets, on a 24-hour clock, with the day when it isn't today: "22:00", "Fri 22:00".
function resetWords(iso) {
  const at = new Date(iso);
  const clock = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return at.toDateString() === new Date().toDateString() ? clock : `${at.toLocaleDateString("en-GB", { weekday: "short" })} ${clock}`;
}

// An agent stopped on a usage or rate limit, in words: when it resets, if that could be told.
const pausedWords = (s) => (s.resetsAt ? `paused · usage limit, resets ${resetWords(s.resetsAt)}` : "paused · usage limit");

// An agent's chip on a row: its state's class and words when it's waiting on you or paused on a limit, else plain.
const AGENT_CHIP = { waiting: "Agent waiting", paused: "Agent paused" };
function agentChip(s) {
  const is = agentState(s);
  return AGENT_CHIP[is] ? [is, AGENT_CHIP[is]] : ["", "Agent"];
}

// The agents on one item, to pick from. From a need, it can also start a new one with the playbook.
function openPicker(itemKey, agents, target, title = itemName(itemKey)) {
  $("picker-title").textContent = `${title} · ${agents.length} agents`;
  $("picker-list").replaceChildren(...agents.map((s) => {
    const t = agentTile(s);
    t.onclick = () => {
      closePicker();
      openAgent(s);
    };
    return t;
  }));
  $("picker-new").hidden = !target;
  $("picker-new").onclick = () => {
    closePicker();
    go(target, true, true);
  };
  $("picker").hidden = false;
}

function closePicker() {
  $("picker").hidden = true;
}

// An agent inside a desktop app (e.g. Conductor) has no terminal here: it opens in the app on the Mac.
async function openInApp(s) {
  const r = await api("/api/focus", { session: sessionId(s) });
  toast(r.ok ? `Opened in ${s.app.name} on your Mac` : r.error, !r.ok);
}

// What tapping an agent does, wherever it's tapped (its tile, the Agents waiting counter, a PR's Agent chip):
// an app's agent opens in the app; an agent in a tab the hook knows opens its inbox here; one outside cmux
// can only be named; anything else is brought forward on the Mac.
function openAgent(s) {
  if (s.app) openInApp(s);
  else if (s.source === "hook" && s.surfaceId && state.can.read) openInbox(sessionId(s));
  else if (s.source === "hook" && !s.workspaceRef) toast(`Running outside cmux, in ${s.cwd.replace(/^\/Users\/[^/]+/, "~")}: open it there`);
  else api("/api/focus", { session: sessionId(s) }).then((r) => toast(r.ok ? "Shown on your Mac" : r.error, !r.ok));
}

// ── other tools (config "tools"): a tab shows one under this header, a button opens one on its own. The header's
// Tools button lists them in the Jump to… overlay.
const upTools = (link) => (state?.tools ?? []).filter((t) => t.up && (!link || t.links[link]));

// target: {} for its home page, { agent } or { pr, repo } for the page about that agent or PR, { feature, ticket } for
// the page about a factory's ticket, or { session, feature, ticket } for the page about a past session on that ticket.
async function openTool(t, target = {}) {
  const r = await api("/api/tool", { tool: t.id, ...target });
  if (!r.ok) return toast(r.error, true);
  // A tool with its own open command is opened by the server when this page is on that computer.
  const src = LOCAL ? (t.ownOpen ? undefined : r.url) : r.proxied;
  if (!src) {
    const m = await api("/api/tool", { tool: t.id, ...target, onMac: true });
    return toast(m.ok ? m.note || `Opened ${t.name} on your Mac` : m.error, !m.ok);
  }
  if (t.show === "tab") showTool(t.id, src);
  else window.open(src, `whosemove-${t.id}`);
}

/** Where openTool will open `t`, in words, decided the same way. */
function howToolOpens(t) {
  if (LOCAL && t.ownOpen) return "opens in its own app";
  if (!LOCAL && !t.remote) return "opens on your computer";
  return t.show === "tab" ? "opens here" : "opens on its own ↗";
}

function showTool(id, src) {
  const f = $("tool-frame");
  if (src && f.src !== src) f.src = src;
  toolView = id;
  showPanes();
  renderMode();
  renderTools();
}

// The tool stays loaded behind the dashboard, so going back to it is instant.
function showDashboard() {
  toolView = null;
  showPanes();
  renderMode();
  renderTools();
}

// One of three fills the page under the header: a tool, Factory mode, or Your moves.
function showPanes() {
  $("tool-view").hidden = !toolView;
  $("factory-view").hidden = !!toolView || !inFactory();
  document.querySelector("main").hidden = !!toolView || inFactory();
}

// The Tools button names the tool on show, lit, so it's clear what's under the header.
function renderTools() {
  const tools = state?.tools ?? [];
  if (toolView && !upTools().length) showDashboard();
  const on = tools.find((t) => t.id === toolView);
  $("tools-open").hidden = !tools.length;
  $("tools-open").classList.toggle("active", !!on);
  $("tools-name").textContent = on ? on.name : "Tools";
  $("tools-open").setAttribute("aria-label", on ? `Tools: ${on.name} on show` : "Tools");
  $("home").classList.toggle("away", !!toolView);
}

function toolChips(link, target) {
  return upTools(link).map((t) => {
    const c = el("span", "row-chip tool", `${t.name} ${t.show === "tab" ? "›" : "↗"}`);
    c.onclick = (e) => {
      e.stopPropagation();
      openTool(t, target);
    };
    return c;
  });
}

// ── rendering
// `tone` is whose move or what state the number stands for: it picks the counter's colour. A `hot` counter glows
// while its number isn't zero. `short` is what a bar with less room calls it.
function counter(label, n, { tone, onTap, hot = false, short }) {
  const active = filter?.label === label;
  const c = el("button", `counter tone-${tone}${hot && n ? " hot" : ""}${n ? "" : " zero"}${active ? " active" : ""}`);
  c.append(el("b", null, String(n)), el("span", "long", label));
  if (short) c.append(el("span", "short", short));
  c.disabled = !n && !active;
  c.onclick = () => {
    if (toolView || inFactory()) navigate("");
    onTap();
  };
  return c;
}

// A counter tap narrows its list; tapping it again shows everything.
function toggleFilter(f, scrollTo) {
  filter = filter?.label === f.label ? null : f;
  render();
  if (filter) $(scrollTo).scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderCounters(snap) {
  const kinds = (ks) => snap.needs.filter((n) => ks.includes(n.kind)).length;
  const waiting = snap.sessions.filter((s) => s.waiting);
  const needs = (label, ks, tone) => counter(label, kinds(ks), { tone, onTap: () => toggleFilter({ label, kinds: ks }, "needs-h") });
  $("counters").replaceChildren(
    counter("Agents waiting", waiting.length, {
      tone: "you",
      hot: true,
      short: "Waiting",
      onTap: () => {
        const id = state.agents?.waiting[0];
        const first = (id && waiting.find((s) => sessionId(s) === id)) ?? waiting[0];
        if (first) openAgent(first);
      },
    }),
    needs("Reviews", ["review", "review-blocked"], "you"),
    needs("CI red", ["ci"], "failing"),
    needs("Changes", ["changes", "bot-changes", "retarget", "conflicts"], "you"),
    needs("To merge", ["merge"], "ready"),
    counter("On reviewers", snap.myPrs.filter((p) => p.waitingOn === "reviewers").length, {
      tone: "them",
      onTap: () => toggleFilter({ label: "On reviewers", prs: "reviewers" }, "prs-h"),
    }),
  );
}

// A section's name, then `note` (a count of what's in it), then, when `filtered`, what the list is narrowed
// to: "Needs you  1 move is yours · CI red ✕". Tap that to clear it.
function heading(id, base, { note = "", filtered = false } = {}) {
  const h = $(id);
  h.replaceChildren(base);
  if (note) h.append(el("em", null, note));
  if (!filtered) return;
  const clear = el("button", "clear-filter", `${filter.label} ✕`);
  clear.onclick = () => toggleFilter(filter);
  h.append(" · ", clear);
}

// "12m", "3h", "2d": how long ago an ISO time was.
function since(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

// The one state an agent's tile shows: its badge says it and its class colours it, the same in every list.
const AGENT_BADGE = { archived: "ARCHIVED", waiting: "WAITING", paused: "PAUSED", done: "DONE", quiet: "QUIET", working: "WORKING" };
function agentState(s, quiet = false) {
  if (s.app?.archived) return "archived";
  if (s.waiting) return "waiting";
  if (s.state === "paused") return "paused";
  if (s.state === "finished") return "done";
  return quiet ? "quiet" : "working";
}

function agentTile(s, quiet = false) {
  const is = agentState(s, quiet);
  const t = el("button", `tile ${is}`);
  const top = el("div", "top");
  top.append(el("span", "badge", AGENT_BADGE[is]), el("span", "title", s.title || s.cwd));
  if (s.app) top.append(el("span", "app", s.app.name));
  else if (s.source === "hook" && !s.workspaceRef) top.append(el("span", "app", "outside cmux"));
  if (s.updatedAt) {
    const ago = since(s.updatedAt);
    top.append(el("span", "when", s.waiting ? `waiting ${ago}` : ago === "now" ? "just now" : `${ago} ago`));
  }
  t.append(top);
  if (is === "paused") t.append(el("div", "pause", pausedWords(s)));
  if (s.question) t.append(el("div", "q", s.question));
  else t.append(el("div", "sub", [s.itemKey, s.cwd.replace(/^\/Users\/[^/]+/, "~")].filter(Boolean).join(" · ")));
  const target = agentTarget(s);
  if (target) {
    const chips = toolChips("agent", target);
    if (chips.length) t.append(el("div", "tool-chips")), t.lastChild.append(...chips);
  }
  t.onclick = () => openAgent(s);
  return t;
}

let showQuiet = false;

// "an hour", "90 minutes", "3 hours": how long an agent has been still before it folds into Quiet.
function quietFor(minutes) {
  if (minutes === 60) return "an hour";
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

// Waiting (longest first), then active (most recent first); quiet ones fold into one row. The server groups them.
function renderAgents(snap) {
  const byId = new Map(snap.sessions.map((s) => [sessionId(s), s]));
  const pick = (ids) => (ids ?? []).map((id) => byId.get(id)).filter(Boolean);
  const g = state.agents ?? { waiting: [], active: [], quiet: [] };
  const waiting = pick(g.waiting);
  const active = pick(g.active);
  const tiles = [...waiting, ...active].map((s) => agentTile(s));
  const quiet = pick(g.quiet);
  if (quiet.length) {
    const fold = el("button", "fold", `${showQuiet ? "▾" : "▸"} Quiet (${quiet.length}): no activity for ${quietFor(state.quietAfterMinutes ?? 60)}`);
    fold.onclick = () => {
      showQuiet = !showQuiet;
      render();
    };
    tiles.push(fold, ...(showQuiet ? quiet.map((s) => agentTile(s, true)) : []));
  }
  const working = active.filter((s) => agentState(s) === "working").length;
  const paused = [...active, ...quiet].filter((s) => agentState(s) === "paused").length;
  heading("agents-h", "Agents", { note: [waiting.length && `${waiting.length} waiting on you`, working && `${working} working`, paused && `${paused} paused`].filter(Boolean).join(" · ") });
  $("agents").replaceChildren(...(tiles.length ? tiles : [el("div", "empty", "No agent sessions.")]));
}

// An item worked on in a desktop app (e.g. Conductor) goes by the app's name for it: the workspace title
// says more than a generated branch like "user/f3lm5".
function itemName(itemKey) {
  const ss = state.snapshot.items.find((i) => i.key === itemKey)?.sessions ?? [];
  const inApp = ss.find((s) => s.app && !s.app.archived) ?? ss.find((s) => s.app);
  return inApp?.title || itemKey;
}

function needTile(n) {
  const canAgent = state.playbookKinds.includes(n.kind);
  const pr = relatedPr(n);
  const t = el("button", `tile k-${n.kind}`);
  t.dataset.item = n.itemKey;
  const top = el("div", "top");
  top.append(el("span", "badge", BADGE[n.kind] ?? n.kind.toUpperCase()), el("span", "key", itemName(n.itemKey)));
  t.append(top, el("div", "sub", n.summary), el("div", "sub", n.detail), el("div", "dest", destination(n)));
  const target = prNumber(n.links?.pr) ? `pr:${prNumber(n.links.pr)}` : n.itemKey;
  t.onclick = () => go(target);
  const chips = el("div", "chips");
  // A ticket on a factory's line: its chip opens that factory at this ticket.
  const factory = factories().find((f) => f.cards.some((c) => c.key === n.itemKey));
  if (factory) {
    const chip = el("span", "chip factory", `${factory.name} ›`);
    chip.onclick = (e) => {
      e.stopPropagation();
      navigate(factoryHash(factory.name, n.itemKey));
    };
    chips.append(chip);
  }
  if (pr) {
    // The PR opens on its own, whatever the tile itself goes to, reusing a tab that already shows it.
    const chip = el("span", "chip pr", "PR");
    chip.onclick = (e) => {
      e.stopPropagation();
      openPr(pr);
    };
    chips.append(chip);
  }
  if (canAgent) {
    // With an agent already on the item, "Agent" goes to it (the server picks the most active) and "+ New" starts
    // another with the playbook's instructions. Without one, "▶ Agent" starts one.
    // With several, "Agent ×N" opens a picker instead of choosing for you.
    const agents = agentsOn(n.itemKey);
    const existing = agents.length > 0;
    const agent = el("span", `chip${agents.length > 1 ? " several" : ""}`, existing ? agentLabel(agents) : "▶ Agent");
    agent.onclick = (e) => {
      e.stopPropagation();
      if (agents.length > 1) openPicker(n.itemKey, agents, target);
      else if (existing && !canOpen(agents[0])) openAgent(agents[0]); // says where it runs
      else go(target, true);
    };
    if (existing) chips.append(newAgentChip(target));
    chips.append(agent);
  }
  if (chips.childElementCount) t.append(chips);
  return t;
}

// The PR a need is about: the one it links, else the item's most recently updated open PR.
function relatedPr(n) {
  const linked = prNumber(n.links?.pr);
  if (linked) return linked;
  const prs = state.snapshot.items.find((i) => i.key === n.itemKey)?.prs ?? [];
  return [...prs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]?.number;
}

// Starting an agent can check out a worktree, so it takes a second tap to confirm.
function newAgentChip(target, cls = "chip") {
  const chip = el("span", `${cls} new`, "+ New");
  let armed;
  chip.onclick = (e) => {
    e.stopPropagation();
    if (!armed) {
      chip.textContent = "Tap again to start";
      chip.classList.add("armed");
      armed = setTimeout(() => {
        armed = undefined;
        chip.textContent = "+ New";
        chip.classList.remove("armed");
      }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    go(target, true, true);
  };
  return chip;
}

// Rerunning only restarts what failed, so one tap does it.
function rerunChip(pr) {
  const chip = el("span", "row-chip rerun", "↻ Rerun failed");
  chip.onclick = async (e) => {
    e.stopPropagation();
    if (chip.classList.contains("busy")) return;
    chip.classList.add("busy");
    chip.textContent = "Rerunning…";
    toast(`Rerunning #${pr.number}'s failed CI…`);
    const r = await api("/api/rerun", { pr: pr.number, repo: pr.repo });
    toast(r.ok ? `Rerunning ${r.runs} failed workflow${r.runs === 1 ? "" : "s"} on #${pr.number}` : r.error ?? "Couldn't rerun it", !r.ok);
    if (!r.ok) {
      chip.classList.remove("busy");
      chip.textContent = "↻ Rerun failed";
    }
  };
  return chip;
}

// ── Two-tap actions on a PR: merge and retarget. Each changes the PR on the code host, so it takes a second tap,
// like starting a new agent. The code host can take a minute to answer, and a state push rebuilds the row meanwhile,
// so what an action is doing is kept here, by action and PR, and a rebuilt chip picks it up.
const CHECK_MS = 700; // the "got it" check, before the wait shows
const FAILED_MS = 4000; // how long a failure stays on the chip before it offers the action again
const ENDED_MS = 120_000; // how long any other ending stays if its row is still there, so a chip is never a dead end
const GIVE_UP_MS = 150_000; // past the server's own wait for the code host
const actions = new Map(); // "merge:acme/shop#12" → { chip, idle, phase, label, hint }
const WAITING = ["working", "pending"];
const RING = '<circle class="ring" cx="8" cy="8" r="6.2"/>';
const TICK = '<path class="tick" pathLength="1" d="M5 8.3l2.1 2.1L11.1 6"/>';
const ARC = '<circle class="arc" pathLength="1" cx="8" cy="8" r="6.2"/>';
const RAYS = `<g class="rays">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path pathLength="1" d="M8 -1.2v-2" transform="rotate(${a} 8 8)"/>`).join("")}</g>`;
const MARKS = {
  check: RING + TICK,
  working: RING + ARC,
  pending: RING + ARC,
  done: `<circle class="ring full" pathLength="1" cx="8" cy="8" r="6.2"/>${TICK}${RAYS}`,
  queued: '<path class="bar" d="M3.5 4.5h9"/><path class="bar" d="M3.5 8h9"/><path class="bar" d="M3.5 11.5h5"/>',
  failed: `${RING}<path class="cross" pathLength="1" d="M5.8 5.8l4.4 4.4"/><path class="cross" pathLength="1" d="M10.2 5.8l-4.4 4.4"/>`,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mark(phase) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "mark");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = MARKS[phase];
  return svg;
}

// `drawn` is for a chip a state push rebuilt: its mark is already there, so it doesn't draw itself again.
function paint(chip, a, drawn = false) {
  chip.dataset.phase = a.phase;
  chip.classList.remove("armed");
  chip.classList.toggle("drawn", drawn);
  chip.setAttribute("aria-disabled", "true");
  chip.title = a.hint ?? "";
  const dots = el("span", "dots");
  dots.append(el("i"), el("i"), el("i"));
  chip.replaceChildren(mark(a.phase), el("span", "chip-label", a.label), ...(WAITING.includes(a.phase) ? [dots] : []));
}

function advance(key, to) {
  const a = actions.get(key);
  Object.assign(a, { hint: undefined }, to);
  paint(a.chip, a);
}

// Back to the button, to try again.
function release(key) {
  const a = actions.get(key);
  if (!a) return;
  actions.delete(key);
  delete a.chip.dataset.phase;
  a.chip.classList.remove("drawn");
  a.chip.removeAttribute("aria-disabled");
  a.chip.title = "";
  a.chip.textContent = a.idle;
}

/**
 * Sends a confirmed action and shows it on its chip: a check that draws itself, the wait, then how it ended.
 * `say.ended(r)` is how a reply that went well ends: its phase and label, the chip's hint, and what the toast says.
 * Every ending lets go of the chip in time: a failure soon, to try again, the others in case the row never leaves.
 */
async function perform(key, chip, say, send) {
  actions.set(key, { chip, idle: say.idle, phase: "check", label: say.doing });
  paint(chip, actions.get(key));
  let answered = false;
  let givingUp;
  const gaveUp = new Promise((r) => (givingUp = setTimeout(() => r({ ok: false, error: "The server didn't answer in time" }), GIVE_UP_MS)));
  const answer = Promise.race([send(), gaveUp])
    .catch(() => ({ ok: false, error: "Couldn't reach the server" }))
    .finally(() => {
      answered = true;
      clearTimeout(givingUp);
    });
  await sleep(CHECK_MS);
  if (!answered) advance(key, { phase: "working" });
  const r = await answer;
  const why = r.error ?? say.failed;
  const end = r.ok ? say.ended(r) : { phase: "failed", label: say.failed, hint: why, toast: why };
  advance(key, end);
  toast(end.toast, end.phase === "failed");
  setTimeout(() => release(key), end.phase === "failed" ? FAILED_MS : ENDED_MS);
}

function twoTapChip(key, kind, say, send) {
  const chip = el("span", `row-chip ${kind}`, say.idle);
  const under = actions.get(key);
  if (under) {
    under.chip = chip;
    paint(chip, under, true);
  }
  let armed;
  chip.onclick = (e) => {
    e.stopPropagation();
    if (actions.has(key)) return;
    if (!armed) {
      chip.textContent = say.armed;
      chip.classList.add("armed");
      armed = setTimeout(() => {
        armed = undefined;
        chip.textContent = say.idle;
        chip.classList.remove("armed");
      }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    perform(key, chip, say, send);
  };
  return chip;
}

const prKey = (pr) => `${pr.repo}#${pr.number}`;

function retargetChip(pr) {
  const say = {
    idle: `↪ Retarget to ${pr.defaultBranch}`,
    armed: "Tap again to retarget",
    doing: "Retargeting",
    failed: "Couldn't retarget",
    ended: (r) => ({ phase: "done", label: `Into ${r.base}`, toast: `#${pr.number} now merges into ${r.base}` }),
  };
  return twoTapChip(`retarget:${prKey(pr)}`, "retarget", say, () => api("/api/retarget", { pr: pr.number, repo: pr.repo }));
}

function mergeChip(pr) {
  const ends = {
    merged: { phase: "done", label: "Merged", toast: `Merged #${pr.number}` },
    queued: { phase: "queued", label: "Queued", toast: `#${pr.number} joined the merge queue` },
    pending: { phase: "pending", label: "Still merging", hint: `GitHub is still merging #${pr.number}: this row goes when it lands`, toast: `GitHub is still merging #${pr.number}` },
  };
  const say = { idle: "Squash & merge", armed: "Tap again to merge", doing: "Merging", failed: "Couldn't merge", ended: (r) => ends[r.outcome] ?? ends.merged };
  return twoTapChip(`merge:${prKey(pr)}`, "merge", say, () => api("/api/merge", { pr: pr.number, repo: pr.repo }));
}

function renderNeeds(snap) {
  const needs = snap.needs
    .filter((n) => n.kind !== "agent" && n.kind !== "stale")
    .filter((n) => !filter?.kinds || filter.kinds.includes(n.kind));
  heading("needs-h", "Needs you", { filtered: !!filter?.kinds, note: needs.length ? `${needs.length} ${needs.length === 1 ? "move is" : "moves are"} yours` : "" });
  $("needs").replaceChildren(...(needs.length ? needs.map(needTile) : [el("div", "empty", "Nothing needs you. Nice.")]));
}

function renderPrs(snap) {
  const shown = snap.myPrs.filter((p) => !filter?.prs || p.waitingOn === filter.prs);
  const onMe = shown.filter((p) => p.waitingOn === "me").length;
  const onThem = shown.length - onMe;
  heading("prs-h", "Your PRs", { filtered: !!filter?.prs, note: [onMe && `${onMe} on you`, onThem && `${onThem} on reviewers`].filter(Boolean).join(" · ") });
  const rows = shown.map((p) => {
    const depth = p.stack?.depth ?? 0;
    // A queued PR is as good as merged: its CI belongs to the queue, so it neither goes red nor offers anything to do.
    const queued = !!p.pr.inMergeQueue;
    const failing = !queued && (p.pr.ci === "FAILURE" || p.pr.ci === "ERROR");
    const conflicts = !queued && p.pr.mergeState === "DIRTY";
    const t = el("button", `tile${p.stack ? " in-stack" : ""}${depth ? " stacked" : ""}${p.ready ? " ready" : ""}${failing ? " failing" : ""}${conflicts ? " conflicts" : ""}${queued ? " queued" : ""}${p.pr.openThreads ? " threads" : ""}${p.waitingOn === "me" ? " on-me" : " on-them"}`);
    t.dataset.item = p.itemKey;
    if (depth) t.style.setProperty("--depth", String(Math.min(depth, 4)));
    // The PR's own title says what it is; its status says what's next.
    const text = el("div", "pr-text");
    const status = p.pr.draft ? p.status.replace(/^draft(\s*·\s*)?/, "") : p.status; // DRAFT has its own tag
    text.append(el("span", "pr-title", p.pr.title));
    // Unresolved review comments get their own line part, in orange like the row's outline.
    const open = p.pr.openThreads ? `${p.pr.openThreads} unresolved comment${p.pr.openThreads === 1 ? "" : "s"}` : "";
    if (status || open) {
      const line = el("span", "pr-status", status);
      if (open && !status.includes("to resolve")) line.append(el("span", "open-threads", `${status ? " · " : ""}${open}`));
      text.append(line);
    }
    t.append(el("span", "badge", queued ? "QUEUED" : p.waitingOn === "me" ? "YOU" : "THEM"), el("span", "key", `#${p.pr.number}`));
    if (p.stack) t.append(el("span", "stack", p.stack.on ? `↳ on #${p.stack.on}` : `Stack of ${p.stack.size}`));
    if (p.pr.draft) t.append(el("span", "draft", "DRAFT"));
    t.append(text);
    // The row is a PR, so a tap opens the PR. Its agent, if any, has its own button.
    t.onclick = () => openPr(p.pr.number);
    const agents = agentsOn(p.itemKey);
    const agent = agents[0];
    // An agent starts with the playbook for this PR's need, or for "waiting" when it has none (as `work go pr:N -s` does).
    const target = `pr:${p.pr.number}`;
    const kind = snap.needs.find((n) => n.links?.pr === p.pr.url)?.kind ?? "waiting";
    const canAgent = !queued && state.playbookKinds.includes(kind);
    if (agent) {
      const [tone, words] = agentChip(agent);
      const chip = el("span", `row-chip${tone ? ` ${tone}` : ""}${agents.length > 1 ? " several" : ""}`, agentLabel(agents, words));
      chip.onclick = (e) => {
        e.stopPropagation();
        if (agents.length > 1) openPicker(p.itemKey, agents, undefined, `#${p.pr.number} ${p.pr.title}`);
        else openAgent(agent);
      };
      if (canAgent) t.append(newAgentChip(target, "row-chip"));
      t.append(chip);
    } else if (canAgent) {
      const start = el("span", "row-chip", "▶ Agent");
      start.onclick = (e) => {
        e.stopPropagation();
        go(target, true);
      };
      t.append(start);
    }
    if (hasWorktree(p.itemKey)) t.append(...toolChips("worktree", { pr: p.pr.number, repo: p.pr.repo }));
    if (failing && state.can?.rerun) t.append(rerunChip(p.pr));
    if (p.pr.belowMerged && state.can?.retarget) t.append(retargetChip(p.pr));
    if (p.ready && state.can?.merge) t.append(mergeChip(p.pr));
    return t;
  });
  $("prs").replaceChildren(...(rows.length ? rows : [el("div", "empty", "No open PRs.")]));
}

// ── Factory mode: every configured factory, then one factory's tickets in waves
// The line's states in the order a bar stacks them, and what each is called.
// test/web-lists.test.ts reads these three out of this file to hold them to the engine's: keep each on one line.
const LINE_STATES = ["done", "needs-you", "in-review", "building", "ready", "held", "blocked"];
const LINE_LABEL = { done: "Done", "needs-you": "Needs you", "in-review": "In review", building: "Building", ready: "Ready", held: "Held", blocked: "Blocked" };
const MOVE_WHO = { you: "You", person: "A person", reviewers: "Reviewers", agent: "An agent", factory: "The factory", upstream: "Upstream", outside: "Outside" };

let readFor = null; // the factory read on being opened, so it's read once per opening
let shownTicket = null; // the address's ticket once it has been scrolled to, so a re-render leaves the page where it is
const reading = new Set(); // factories being read now
const readErrors = new Map(); // factory → why its read on opening never reached its source, which no snapshot can say
const openWarnings = new Set(); // overview rows whose warnings are unfolded

// Goes to an address, "" being Your moves, leaving the last one a Back away. Asking for the address already shown
// still closes a tool, as the home button always has.
function navigate(hash) {
  toolView = null;
  if (hash !== location.hash) {
    history.pushState({ whosemove: entry + 1 }, "", hash || location.pathname + location.search);
    topEntry(entry + 1);
  }
  applyRoute();
}

// The address changed: by a tap here, a link, Back or Forward. Going anywhere else closes a tool on show.
function applyRoute() {
  const next = readRoute();
  const factoryChanged = next.factory !== route.factory;
  const changed = factoryChanged || next.ticket !== route.ticket;
  if (factoryChanged) {
    readFor = null; // opening a factory again reads it again
    $("factory-view").replaceChildren(); // a different board starts at its first wave
  }
  if (changed) {
    toolView = null;
    shownTicket = null;
  }
  route = next;
  readOpened();
  if (changed) remember(placeHere());
  render();
}

// ── Back and Forward: the browser's own history. Each of this page's entries is numbered in its state, so the
// header's arrows know whether there is anywhere to go, and the browser's own Back still works as it always has.
const FURTHEST_KEY = "whosemove.furthest"; // in sessionStorage, so a reload keeps it: the furthest entry forward
let entry = 0; // the number of the entry on show
let furthest = 0;

function renderSteps() {
  $("back").disabled = entry <= 0;
  $("forward").disabled = entry >= furthest;
}

/** Entry `n` is new, on top: anything that was forward of it is gone, as in the browser. */
function topEntry(n) {
  entry = furthest = n;
  try { sessionStorage.setItem(FURTHEST_KEY, String(furthest)); } catch {}
  renderSteps();
}

// The address changed by Back, Forward or a link. A link's entry has no number yet: it's a new one on top.
// Both popstate and hashchange call it, so it does nothing the second time.
function numberEntry() {
  const n = history.state?.whosemove;
  if (!Number.isInteger(n)) {
    history.replaceState({ whosemove: entry + 1 }, "");
    return topEntry(entry + 1);
  }
  entry = n;
  furthest = Math.max(furthest, n);
  renderSteps();
}

function firstEntry() {
  const n = history.state?.whosemove;
  if (!Number.isInteger(n)) {
    history.replaceState({ whosemove: 0 }, "");
    return topEntry(0);
  }
  let kept = 0;
  try { kept = Number(sessionStorage.getItem(FURTHEST_KEY)) || 0; } catch {}
  entry = n;
  furthest = Math.max(kept, n);
  renderSteps();
}

const goBack = () => entry > 0 && history.back();
const goForward = () => entry < furthest && history.forward();

// Reads the factory the address names, once per opening: when the address changes, and when the first state says
// which factories there are.
function readOpened() {
  const name = route.factory;
  if (!name || readFor === name || !state?.can?.refresh || !factories().some((f) => f.name === name)) return;
  readFor = name;
  readFactory(name);
}

// Reads a factory now rather than at its next timed read. The new state arrives on its own. One read at a time: a
// factory reopened while it's being read waits for that read.
async function readFactory(name) {
  if (reading.has(name)) return;
  reading.add(name);
  readErrors.delete(name);
  let error;
  try {
    const { status, data } = await request("/api/refresh", { feature: name });
    // A 502 is the source failing: the server puts that in the factory's own warnings, which arrive with the state
    // and go when a later read works. Anything else only this page knows.
    if (!data.ok && status !== 502) error = `Couldn't read it: ${data.error ?? `HTTP ${status}`}`;
  } catch {
    error = "Couldn't reach the server";
  }
  reading.delete(name);
  if (error) readErrors.set(name, error);
  render();
}

function renderMode() {
  const n = factories().length;
  $("mode").hidden = !n && !inFactory(); // on a factory the focus hides, Your moves is still the way back
  $("mode-count").textContent = String(n);
  // With a tool on show neither view is: the tool's own tab is the one lit.
  const moves = !toolView && !inFactory();
  const factory = !toolView && inFactory();
  $("mode-moves").classList.toggle("on", moves);
  $("mode-factory").classList.toggle("on", factory);
  $("mode-moves").setAttribute("aria-pressed", String(moves));
  $("mode-factory").setAttribute("aria-pressed", String(factory));
}

// ── the header's fit: one row while everything fits, the counters saying less as the window narrows
// Each fit is tried in turn and the first with room is kept: the full labels; short ones; short ones without the
// counters at zero; the counters on a row of their own; and, on a phone or when even that is too wide, the navigation
// on a row of its own too, over the counters three to a row. style.css draws each from header[data-fit].
const HEADER_FITS = ["full", "short", "tight", "rows", "stack"];
const PHONE = matchMedia("(max-width: 600px)"); // style.css's phone block is this wide too
const SUBPIXEL = 0.5; // a zoomed page measures in fractions of a px
function fitHeader() {
  const header = document.querySelector("header");
  const controls = header.querySelector(".conn"); // the last thing on the top row: a layout too wide pushes it past the edge
  const edge = () => header.getBoundingClientRect().right - parseFloat(getComputedStyle(header).paddingRight);
  // On a row of their own the counters push nothing: too wide, they run past their own end instead.
  const spills = () => controls.getBoundingClientRect().right > edge() + SUBPIXEL || $("counters").scrollWidth > $("counters").clientWidth;
  for (const fit of PHONE.matches ? ["stack"] : HEADER_FITS) {
    header.dataset.fit = fit;
    if (!spills()) break;
  }
}
// Something in the controls came or went between renders (the screen-on sun, for one). On the next frame, since
// fitting changes the size being watched.
new ResizeObserver(() => requestAnimationFrame(fitHeader)).observe(document.querySelector(".conn"));

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

// A factory's tickets as one bar, a segment per state, as wide as its share.
function stateBar(f) {
  const bar = el("div", "fbar");
  for (const s of LINE_STATES) {
    if (!f.counts[s]) continue;
    const seg = el("i", `s-${s}`);
    seg.style.flex = String(f.counts[s]);
    bar.append(seg);
  }
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", LINE_STATES.filter((s) => f.counts[s]).map((s) => `${f.counts[s]} ${LINE_LABEL[s].toLowerCase()}`).join(", "));
  return bar;
}

function stateChips(f) {
  const chips = el("div", "fstates");
  for (const s of LINE_STATES) {
    if (!f.counts[s]) continue;
    const c = el("span", `fcount s-${s}`);
    c.append(el("b", null, String(f.counts[s])), LINE_LABEL[s]);
    chips.append(c);
  }
  return chips;
}

function fact(cls, value, label) {
  const k = el("span", `fact ${cls}`);
  k.append(el("b", null, value), el("span", null, label));
  return k;
}

const waveCount = (f) => Math.max(0, ...f.cards.map((c) => c.wave));

// What a factory is made of: its bar and chips, then done of total, how many waves, and how long the critical path is.
function factorySummary(f) {
  const states = el("div", "frow-states");
  states.append(stateBar(f), stateChips(f));
  const waves = waveCount(f);
  const facts = el("div", "frow-facts");
  facts.append(
    fact("fact-done", `${f.counts.done}/${f.cards.length}`, "done"),
    fact("fact-waves", String(waves), waves === 1 ? "wave" : "waves"),
    fact("fact-critical", String(f.criticalPath.length), "critical path"),
  );
  return { states, facts };
}

function warningList(warnings) {
  const list = el("ul", "fwarn");
  list.append(...warnings.map((w) => el("li", null, w)));
  return list;
}

// A factory's warning count on the overview: a tap unfolds the warnings under its row, and another folds them away.
function warningsToggle(f) {
  const n = f.warnings.length;
  const warn = el("button", `fact warn${n ? "" : " none"}`);
  warn.append(el("b", null, `⚠ ${n}`), el("span", null, n === 1 ? "warning" : "warnings"));
  warn.disabled = !n;
  warn.setAttribute("aria-expanded", String(n > 0 && openWarnings.has(f.name)));
  warn.onclick = () => {
    if (!openWarnings.delete(f.name)) openWarnings.add(f.name);
    render();
  };
  return warn;
}

// One factory on the overview. Not read yet, or its read failed: the row stays, and says why in place of its bar.
function factoryRow(f) {
  const unread = !f.cards.length;
  const row = el("article", `frow${unread ? " unread" : ""}`);
  row.dataset.factory = f.name;
  const open = el("a", "frow-open");
  open.href = factoryHash(f.name);
  open.append(el("b", null, f.name));
  const name = el("div", "frow-name");
  name.append(open, el("span", "frow-sub", unread ? "nothing read" : plural(f.cards.length, "ticket")));
  row.append(name);
  if (unread) {
    row.append(el("div", "frow-note", f.warnings.join(" · ") || "Not read yet"));
  } else {
    const { states, facts } = factorySummary(f);
    facts.append(warningsToggle(f));
    row.append(states, facts);
    if (f.warnings.length && openWarnings.has(f.name)) row.append(warningList(f.warnings));
  }
  row.append(el("span", "frow-go", "›"));
  return row;
}

// A focus can hide factories: the overview counts them, with a way back to All.
function factoryOverview(fs) {
  const head = el("div", "fov-head");
  const elsewhere = state.focus?.hiddenFactories.length ?? 0;
  head.append(el("b", null, "Factories"), el("span", null, elsewhere ? `${fs.length} shown · ${elsewhere} in other focuses` : `${fs.length} configured`));
  if (elsewhere) head.append(showAllButton());
  return [head, ...fs.map(factoryRow)];
}

function newTabLink(cls, text, url) {
  const a = el("a", cls, text);
  Object.assign(a, { href: url, target: "_blank", rel: "noopener" });
  return a;
}

// One ticket on the board. A tap anywhere on it opens its PR, or its ticket when it has none; its key always opens the ticket.
function waveCard(c, target) {
  const card = el("article", `fcard s-${c.state}${c.critical ? " critical" : ""}${c.key === target ? " target" : ""}`);
  card.dataset.key = c.key;
  const pr = c.prs[0];
  const top = el("div", "fcard-top");
  top.append(newTabLink("fkey", c.key, c.url), el("span", "fstate", LINE_LABEL[c.state]));
  card.append(top, newTabLink("ftitle", c.title, pr?.url ?? c.url));
  if (c.move) {
    const move = el("div", "fmove");
    move.append(el("b", null, c.move.who === "person" && c.move.name ? c.move.name : MOVE_WHO[c.move.who]), el("span", null, c.move.why));
    card.append(move);
  }
  const meta = el("div", "fmeta");
  if (c.critical) meta.append(el("span", "fcrit", "◆ critical"));
  if (c.station) meta.append(el("span", "fstation", `at ${c.station}`));
  if (c.frees) meta.append(el("span", "ffrees", `frees ${c.frees}`));
  meta.append(el("span", "fdest", pr ? `→ PR #${pr.number}` : "→ ticket"));
  card.append(meta);
  if (c.sessions.length) {
    const chips = el("div", "fchips");
    for (const s of c.sessions) {
      const [tone, words] = agentChip(s);
      const a = el("button", `row-chip${tone ? ` ${tone}` : ""}`, words);
      a.onclick = () => openAgent(s);
      chips.append(a);
    }
    card.append(chips);
  }
  return card;
}

// A factory's tickets as a board: a column per wave, each card railed in its state's colour. It needs nothing but the
// view it's given, so it can stand in wherever a wider picture doesn't fit. `target` is the key of a card to mark.
function waveBoard(f, target) {
  const board = el("div", "waves");
  for (let w = 1; w <= waveCount(f); w++) {
    const cards = f.cards.filter((c) => c.wave === w);
    const h = el("h3", null, `Wave ${w}`);
    h.append(el("span", null, `${cards.filter((c) => c.state === "done").length}/${cards.length}`));
    const col = el("section", "wave");
    col.append(h, ...cards.map((c) => waveCard(c, target)));
    board.append(col);
  }
  return board;
}

// One factory: where it is, what it's made of, then its board. `f` is missing when the address names no factory here.
function factoryPage(name, f) {
  const back = el("a", "fback", "‹");
  back.href = factoryHash();
  back.setAttribute("aria-label", "All factories");
  const all = el("a", null, "Factory");
  all.href = factoryHash();
  const crumb = el("div", "fcrumb");
  crumb.append(all, el("i", null, "›"), el("b", null, name));
  const bar = el("div", "fhead");
  bar.append(back, crumb);
  if (reading.has(name)) {
    const status = el("span", "freading", "reading…");
    status.setAttribute("role", "status");
    bar.append(status);
  }
  if (!f && state.focus?.hiddenFactories.includes(name)) {
    const note = el("div", "empty", `“${name}” is in another focus. `);
    note.append(showAllButton());
    return [bar, note];
  }
  if (!f) return [bar, el("div", "empty", `No factory called “${name}” is configured.`)];
  const parts = [bar];
  if (readErrors.has(name)) parts.push(el("div", "ferror", readErrors.get(name)));
  if (f.cards.length) {
    const { states, facts } = factorySummary(f);
    const sum = el("div", "fsum");
    sum.append(states, facts);
    parts.push(sum);
  }
  if (f.warnings.length) parts.push(warningList(f.warnings));
  parts.push(f.cards.length ? waveBoard(f, route.ticket) : el("div", "empty", reading.has(name) ? "Reading it for the first time…" : "Nothing read yet."));
  return parts;
}

// A tool as God's-eye is lent it: what it needs to draw a button for it.
const lentTools = (link) => upTools(link).map(({ id, name, show, ownOpen }) => ({ id, name, show, ownOpen }));

// God's-eye (web/factory.js) is the picture of a factory wherever it fits; the wave board is for a phone.
const WIDE = matchMedia("(min-width: 700px) and (min-height: 500px)");
const godsEye = () => (WIDE.matches ? window.godsEye : undefined);

function renderFactory() {
  if (!inFactory()) return;
  const view = $("factory-view");
  if (!route.factory) {
    window.godsEye?.close(); // the overview takes the picture's place
    view.classList.remove("eye");
    return view.replaceChildren(...factoryOverview(factories()));
  }
  const f = factories().find((x) => x.name === route.factory);
  const eye = f?.cards.length ? godsEye() : undefined;
  view.classList.toggle("eye", !!eye);
  if (eye) {
    // It keeps what it has drawn and changes only what this update changed, so it is handed the view, not rebuilt.
    return eye.render(view, f, {
      ticket: route.ticket, orbit: !!state?.orbit, reading: reading.has(f.name), error: readErrors.get(f.name), tools: lentTools("ticket"),
      linkTools: { agent: lentTools("agent"), worktree: lentTools("worktree"), session: lentTools("session") }, withWorktree: f.cards.filter((c) => hasWorktree(c.key)).map((c) => c.key), agentTarget, agentState, pausedWords,
      labels: { LINE_STATES, LINE_LABEL, MOVE_WHO }, factoryHash, navigate, openPr, openAgent, openTool, toast,
    });
  }
  window.godsEye?.close(); // the board takes the picture's place
  // A live update rebuilds the board: keep the reader where they had scrolled to.
  const { scrollLeft = 0 } = view.querySelector(".waves") ?? {};
  view.replaceChildren(...factoryPage(route.factory, f));
  const board = view.querySelector(".waves");
  if (board) board.scrollLeft = scrollLeft;
  const target = route.ticket && view.querySelector(".fcard.target");
  if (target && shownTicket !== route.ticket) {
    shownTicket = route.ticket;
    target.scrollIntoView({ block: "center", inline: "center" });
  }
}

function render() {
  if (!state) return;
  const snap = state.snapshot;
  renderCounters(snap);
  renderAgents(snap);
  renderNeeds(snap);
  renderPrs(snap);
  renderMode();
  showPanes();
  renderUpdate(state.update);
  renderWhatsNew(state.whatsNew);
  renderTools();
  renderFocus();
  showReadAt(snap.generatedAt);
  $("refresh").hidden = !state.can?.refresh;
  renderRefresh();
  fitHeader(); // after the Refresh label is set: its width counts towards which layout fits
  renderFactory(); // once the header is final: a ticket's address scrolls the board against its height
  if (openSession) updateInboxHeader();
  window.jumpTo?.refresh();
  const waiting = snap.sessions.filter((s) => s.waiting).length;
  const name = state.focus?.current ? `whosemove · ${state.focus.current}` : "whosemove";
  document.title = waiting ? `(${waiting}) ${name}` : name;
}

function showReadAt(iso) {
  $("updated").textContent = new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// ── Refresh: drains toward the next timed read, and spins while a read it stands for is running.
const DRAIN_MIN_MS = 20_000; // under this the drain would just flicker
const DRAIN_JITTER_MS = 1_000; // the same read seen again a little later over the network: left running (a restart lands in the same place, this only saves the reflow)
let pressed = false; // Refresh now asked for and not yet answered
let clockAt = 0; // when the clock arrived: its dueInMs counts from then
let drain = null; // the read the drain runs toward, so a render doesn't restart it

function receiveState(s) {
  state = s;
  clockAt = Date.now();
}

function setClock(clock) {
  state.clock = clock;
  clockAt = Date.now();
  renderRefresh();
}

// The open factory's clock, else the ports': whichever the next timed read on screen comes from.
function shownClock() {
  const c = state?.clock;
  if (!c) return null;
  const name = inFactory() && route.factory ? route.factory : null;
  if (!name) return { factory: null, clock: c.ports, reading: c.reading.ports };
  return { factory: name, clock: c.features[name], reading: c.reading.features.includes(name) };
}

function renderRefresh() {
  const b = $("refresh");
  const shown = shownClock();
  const busy = pressed || !!shown?.reading;
  b.disabled = busy;
  b.classList.toggle("busy", busy);
  b.setAttribute("aria-busy", String(busy));
  const clock = shown?.clock;
  if (busy || !clock || clock.dueInMs === null || clock.intervalMs < DRAIN_MIN_MS) {
    b.classList.remove("draining");
    drain = null;
    return;
  }
  const dueAt = clockAt + clock.dueInMs;
  const { factory } = shown;
  if (drain && drain.factory === factory && Math.abs(drain.dueAt - dueAt) < DRAIN_JITTER_MS) return;
  drain = { factory, dueAt };
  b.style.setProperty("--drain-ms", `${clock.intervalMs}ms`);
  b.style.setProperty("--drain-delay", `${Math.min(0, dueAt - Date.now() - clock.intervalMs)}ms`); // already part drained
  b.classList.remove("draining");
  void b.offsetWidth; // restarts the animation
  b.classList.add("draining");
}

// Reads every source again now, rather than at the next timed read.
async function refreshNow() {
  pressed = true;
  renderRefresh();
  try {
    const r = await api("/api/refresh", {});
    if (r.ok) {
      state.snapshot.generatedAt = r.generatedAt; // nothing changed means nothing is pushed, so keep the new time
      showReadAt(r.generatedAt);
    }
    else toast(r.error ?? "Couldn't refresh", true);
  } catch {
    toast("Couldn't reach the server", true);
  } finally {
    pressed = false;
    renderRefresh();
  }
}

// A newer version: install it, or (already installed) restart the server, which serves the version it started with.
// Pressing it does the work on the server: installs the update, then restarts into it. A server that can't says how to by hand.
let changing = null; // what the server was asked to do and hasn't finished: "Updating…" or "Restarting…"
const RESTART_PATIENCE_MS = 90_000;
function renderUpdate(u) {
  const b = $("update");
  b.hidden = !u;
  if (!u) return;
  b.disabled = !!changing;
  b.textContent = changing ?? (u.kind === "restart" ? "⬆ Restart work serve" : "⬆ Update");
  b.onclick = () => applyUpdate(u);
}

/** Installs update `u` and restarts into it, or just restarts; a server that can't says how to by hand. */
function applyUpdate(u) {
  if (u.kind === "restart" && state.can?.restart) return changeServer("Restarting…", "/api/restart");
  if (u.kind === "update" && state.can?.update) return changeServer("Updating…", "/api/update");
  const n = u.behind === 1 ? "1 new commit" : `${u.behind} new commits`;
  toast(u.kind === "restart"
    ? "work was updated: on your Mac, stop work serve (Ctrl+C) and run it again"
    : `${n}: on your Mac, run work update, then restart work serve`);
}

// Asks the server to restart, or to update and then restart. It goes away for a moment; the connection comes back by
// itself, and a state from a server started since loads that server's page (see connect).
async function changeServer(saying, path) {
  const say = (what) => {
    changing = what;
    renderUpdate(state.update);
  };
  say(saying);
  const r = await api(path, {}).catch(() => ({ ok: false, error: "Couldn't reach the server" }));
  if (!r.ok) {
    say(null);
    return toast(r.error ?? "That didn't work", true);
  }
  if (r.updated === false) {
    say(null);
    return toast("Already up to date");
  }
  say("Restarting…");
  setTimeout(() => {
    say(null);
    toast("The server hasn't come back: on your Mac, see ~/.cache/work/serve.log", true);
  }, RESTART_PATIENCE_MS);
}

// ── what's new: what changed in the version the server now serves, shown once per version on this device
const SEEN_KEY = "work-whats-new";
let seenVersion = null; // for a browser that won't keep it
function renderWhatsNew(w) {
  let seen = seenVersion;
  try { seen = localStorage.getItem(SEEN_KEY) ?? seen; } catch {}
  $("whats-new").hidden = !w || seen === w.version;
  if ($("whats-new").hidden) return;
  const group = (title, cls, changes) => {
    if (!changes.length) return [];
    const list = el("ul", cls);
    for (const c of changes) {
      const item = el("li", null, c.text);
      if (c.pr) item.append(" ", el("span", null, `#${c.pr}`));
      list.append(item);
    }
    return [el("h3", null, title), list];
  };
  $("whats-new-list").replaceChildren(...group("New", "added", w.added), ...group("Fixed", "fixed", w.fixed));
  $("whats-new-close").onclick = () => {
    seenVersion = w.version;
    try { localStorage.setItem(SEEN_KEY, w.version); } catch {}
    $("whats-new").hidden = true;
  };
}

// ── Recent: the last places visited on this device, for the Jump to… hub
const RECENT_KEY = "whosemove.recent";
const RECENT_KEPT = 9; // the hub shows eight: it leaves out the place on show

function readRecent() {
  try {
    const kept = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((p) => p && typeof p.id === "string" && typeof p.label === "string") : [];
  } catch {
    return [];
  }
}

function remember(place) {
  const kept = [place, ...readRecent().filter((p) => p.id !== place.id)].slice(0, RECENT_KEPT);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(kept)); } catch { /* private browsing: nothing is kept */ }
}

/** The place the address shows, as Recent keeps it: a view, a factory, or one of its tickets. */
function placeHere() {
  if (!inFactory()) return { id: "view:moves", icon: "view", hash: "", label: "Your moves" };
  const name = route.factory;
  if (!name) return { id: "view:factories", icon: "view", hash: factoryHash(), label: "Factory list" };
  if (!route.ticket) return { id: `factory:${name}`, icon: "factory", hash: factoryHash(name), label: name, hint: "factory" };
  const card = factories().find((f) => f.name === name)?.cards.find((c) => c.key === route.ticket);
  return { id: `ticket:${name}:${route.ticket}`, icon: "ticket", hash: factoryHash(name, route.ticket), key: route.ticket, label: card?.title ?? "", hint: name };
}

// A ticket or PR on Your moves, picked in Jump to…: the page goes there, unnarrowed, and its tile lights up a moment.
// `list` is "needs" or "prs", the list it's on.
function showItem(key, list) {
  filter = null;
  navigate("");
  const tile = [...document.querySelectorAll(`#${list} [data-item]`)].find((t) => t.dataset.item === key);
  if (!tile) return toast(`${key} isn't on Your moves any more`, true);
  const label = list === "prs" ? tile.querySelector(".pr-title")?.textContent : tile.querySelector(".sub")?.textContent;
  remember({ id: `item:${list}:${key}`, icon: "ticket", item: key, list, key, label: label ?? "", hint: "Your moves" });
  tile.scrollIntoView({ block: "center", behavior: "smooth" });
  tile.classList.remove("flash");
  void tile.offsetWidth; // restarts the animation
  tile.classList.add("flash");
}

// ── Jump to…: what the overlay (web/jump.js) lists, built afresh each time it asks
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** ⌘ on a Mac, Ctrl elsewhere, alone: what ⌘K is pressed with. */
const commandKey = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
const jumpHost = { commandKey, catalog: () => ({ recent: recentEntries(), tools: toolEntries(), views: viewEntries(), tickets: ticketEntries(), commands: commandEntries() }) };

function openJump(scope = null) {
  window.jumpTo?.open(jumpHost, { scope });
}

const goPlace = (p) => (p.item ? showItem(p.item, p.list) : navigate(p.hash));
const hereId = () => (toolView ? null : placeHere().id);

function recentEntries() {
  const here = hereId();
  return readRecent().filter((p) => p.id !== here).slice(0, RECENT_KEPT - 1).map((p) => ({ ...p, run: () => goPlace(p) }));
}

// Every configured tool, with whether it answers: one that doesn't is listed, greyed out, so it's plain why it won't open.
function toolEntries() {
  return (state?.tools ?? []).map((t) => {
    const on = toolView === t.id;
    const how = !t.up ? "not answering" : on ? "on show" : howToolOpens(t);
    return { id: `tool:${t.id}`, icon: "tool", label: t.name, also: t.id, hint: how, dot: t.up ? "up" : "down", disabled: !t.up, here: on, run: () => (on ? showDashboard() : openTool(t)) };
  });
}

/** What the factory picture on show lets Jump to… change: nothing when there's none. */
const pictureControls = () => (!toolView && inFactory() && route.factory ? window.godsEye?.controls?.() ?? null : null);

function viewEntries() {
  const here = hereId();
  const view = (id, label, hash, hint, icon = "view") => ({ id, icon, label, hint, here: here === id, run: () => navigate(hash) });
  const fs = factories();
  const out = [view("view:moves", "Your moves", "", "whose move it is")];
  if (fs.length) out.push(view("view:factories", "Factory list", factoryHash(), `${fs.length} configured`));
  for (const f of fs) out.push(view(`factory:${f.name}`, f.name, factoryHash(f.name), f.cards.length ? `factory · ${f.counts.done}/${f.cards.length} done` : "factory", "factory"));
  const picture = pictureControls();
  if (picture && picture.orbit !== null) {
    const to = picture.orbit ? "gods-eye" : "orbit";
    out.push({ id: "view:picture", icon: "orbit", label: picture.orbit ? "God's-eye" : "Orbit", hint: `${route.factory} as ${picture.orbit ? "a map" : "an orbit"}`, run: () => picture.setPicture(to) });
  }
  return out;
}

const WAITING_ON = { me: ["YOU", "s-needs-you"], reviewers: ["THEM", "s-in-review"] };

// Tickets wherever they show: on Your moves (each need, and each of your PRs) and on every factory's line.
function ticketEntries() {
  const snap = state?.snapshot;
  if (!snap) return [];
  const title = (key) => snap.items.find((i) => i.key === key)?.title;
  const needs = [];
  const seen = new Set();
  for (const n of snap.needs) {
    if (n.kind === "agent" || n.kind === "stale" || seen.has(n.itemKey)) continue;
    seen.add(n.itemKey);
    needs.push({
      id: `need:${n.itemKey}`, icon: "ticket", key: n.itemKey, label: title(n.itemKey) || n.summary, also: itemName(n.itemKey), hint: "needs you",
      badge: { text: BADGE[n.kind] ?? n.kind.toUpperCase(), tone: "s-needs-you" }, run: () => showItem(n.itemKey, "needs"),
    });
  }
  const prs = snap.myPrs.map((p) => {
    const [text, tone] = p.pr.inMergeQueue ? ["QUEUED", "s-done"] : WAITING_ON[p.waitingOn] ?? WAITING_ON.reviewers;
    return { id: `pr:${p.pr.repo}#${p.pr.number}`, icon: "ticket", key: `#${p.pr.number}`, label: p.pr.title, also: p.itemKey, hint: "your PR", badge: { text, tone }, run: () => showItem(p.itemKey, "prs") };
  });
  const cards = factories().flatMap((f) => f.cards.map((c) => ({
    id: `card:${f.name}:${c.key}`, icon: "ticket", key: c.key, label: c.title, hint: f.name,
    badge: { text: LINE_LABEL[c.state], tone: `s-${c.state}` }, run: () => navigate(factoryHash(f.name, c.key)),
  })));
  return [...needs, ...prs, ...cards];
}

// `>` in Jump to…: what can be done from here, and only that.
function commandEntries() {
  const can = state?.can ?? {};
  const u = state?.update;
  const cmd = (id, label, hint, run) => ({ id: `cmd:${id}`, icon: "command", label, hint, run });
  const out = [];
  if (can.refresh) out.push(cmd("refresh", "Refresh now", "read everything again", refreshNow));
  if (u && !changing) out.push(cmd("update", u.kind === "restart" ? "Restart work serve" : "Update", u.kind === "restart" ? "into the version installed" : "install the new version, then restart", () => applyUpdate(u)));
  else if (!u && can.refresh) out.push(cmd("check", "Check for updates", "and read everything again", checkForUpdates));
  if (can.restart && !changing && u?.kind !== "restart") out.push(cmd("restart", "Restart server", "work serve starts again in place", restartServer));
  const picture = pictureControls();
  if (picture && picture.orbit !== null) out.push(cmd("picture", picture.orbit ? "Show God's-eye" : "Show Orbit", route.factory, () => picture.setPicture(picture.orbit ? "gods-eye" : "orbit")));
  if (picture) out.push(cmd("line", picture.folded ? "Unfold the line" : "Fold the line", "the bays under the picture", () => picture.setFolded(!picture.folded)));
  out.push(cmd("copy", "Copy current URL", "this page's address, without the token", copyUrl));
  return out;
}

function restartServer() {
  toast("Restarting work serve…"); // with no update, the header has no button to say so
  changeServer("Restarting…", "/api/restart");
}

async function checkForUpdates() {
  toast("Checking for a new version…");
  await refreshNow();
}

async function copyUrl() {
  try {
    await navigator.clipboard.writeText(location.href);
    toast("Copied this page's address");
  } catch {
    toast(`This browser won't copy here: ${location.href}`, true); // e.g. over plain http, where there's no clipboard
  }
}

// ── agent inbox
function currentSession() {
  return state?.snapshot.sessions.find((s) => sessionId(s) === openSession);
}

function updateInboxHeader() {
  const s = currentSession();
  if (!s) return;
  $("inbox-title").textContent = s.title || s.cwd;
  $("inbox-question").textContent = s.question ?? (s.waiting ? "Waiting for you" : "Working");
}

async function refreshScreen() {
  if (!openSession) return;
  if (!state?.can.read) {
    $("screen").textContent = "This sessions adapter can't read terminals.";
    return;
  }
  const r = await api(`/api/screen?session=${encodeURIComponent(openSession)}&lines=80`);
  const pre = $("screen");
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
  pre.textContent = r.ok ? r.text : r.error;
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

function openInbox(id) {
  openSession = id;
  updateInboxHeader();
  $("screen").textContent = "…";
  $("inbox").hidden = false;
  refreshScreen().then(() => ($("screen").scrollTop = $("screen").scrollHeight));
  clearInterval(screenTimer);
  screenTimer = setInterval(refreshScreen, 1500);
}

function closeInbox() {
  openSession = null;
  clearInterval(screenTimer);
  $("inbox").hidden = true;
}

async function send(body) {
  const r = await api("/api/send", { session: openSession, ...body });
  if (!r.ok) toast(r.error, true);
  setTimeout(refreshScreen, 250);
}

$("inbox-close").onclick = closeInbox;
$("picker-close").onclick = closePicker;
$("inbox-focus").onclick = async () => {
  const r = await api("/api/focus", { session: openSession });
  toast(r.ok ? "Brought it forward on your Mac" : r.error, !r.ok);
};
document.querySelectorAll(".keys button").forEach((b) => {
  b.onclick = () => (b.dataset.key ? send({ key: b.dataset.key }) : send({ text: b.dataset.text }));
});
$("reply").onsubmit = (e) => {
  e.preventDefault();
  const input = $("reply-text");
  const text = input.value.replace(/[\r\n]+/g, " ").trim();
  if (!text) return;
  send({ text, submit: true });
  input.value = "";
};

// ── focus (config "focus"): All, or one named slice of the work, such as work or side projects. The server sends the
// state as the chosen focus shows it, so the counters, lists and title all follow. The choice is kept on this device and
// in the address (?focus=, beside the #route), so a bookmark or a shared link opens on it. "" is All; never chosen, the
// server's default (work serve --focus) applies.
const FOCUS_KEY = "work-focus";
const ALL = ""; // the focus that is every focus: no filter
let focusWish = new URLSearchParams(location.search).get("focus");
if (focusWish !== null) saveFocus(focusWish);
else {
  try { focusWish = localStorage.getItem(FOCUS_KEY); } catch {}
  if (focusWish !== null) showFocusInAddress(focusWish); // chosen on an earlier visit: still a choice, so shared too
}

function saveFocus(name) {
  try { localStorage.setItem(FOCUS_KEY, name); } catch {}
}

// The focus asked for, as a query parameter after `sep`; nothing when it was never chosen.
const focusQuery = (sep) => (focusWish === null ? "" : `${sep}focus=${encodeURIComponent(focusWish)}`);

// The address says the focus chosen, so copying it shares the view. Only a choice writes it: a device that never chose
// keeps following the server's default. Replaced, not pushed: Back goes between places.
function showFocusInAddress(name) {
  const q = new URLSearchParams(location.search);
  if (name) q.set("focus", name);
  else q.delete("focus");
  const search = q.toString() ? `?${q}` : "";
  if (search !== location.search) history.replaceState(history.state, "", location.pathname + search + location.hash);
}

// For something a focus hides: a tap shows All.
function showAllButton() {
  const all = el("button", "clear-filter", "Show All");
  all.onclick = () => chooseFocus(ALL);
  return all;
}

async function chooseFocus(name) {
  focusWish = name;
  saveFocus(name);
  showFocusInAddress(name);
  if (socket?.readyState === WebSocket.OPEN) return socket.send(JSON.stringify({ type: "focus", focus: name }));
  const s = await api(`/api/state${focusQuery("?")}`);
  if (!s.snapshot) return;
  receiveState(s);
  readOpened();
  render();
}

const HIDDEN_KINDS = [["needs", "move", "moves"], ["agents", "agent", "agents"], ["prs", "PR", "PRs"], ["factories", "factory", "factories"]];

// The switcher, then how much the focus leaves out: a tap on that shows All, so nothing is out of reach.
function renderFocus() {
  const f = state.focus;
  const bar = $("focus");
  bar.hidden = !f;
  if (!f) return;
  const choice = (name, label) => {
    const on = f.current === name;
    const b = el("button", on ? "on" : null, label);
    b.setAttribute("aria-pressed", String(on));
    b.onclick = () => !on && chooseFocus(name);
    return b;
  };
  const parts = [choice(ALL, "All"), ...f.names.map((n) => choice(n, n))];
  const hidden = HIDDEN_KINDS.filter(([k]) => f.hidden[k] > 0);
  const total = hidden.reduce((sum, [k]) => sum + f.hidden[k], 0);
  if (f.current !== ALL && total) {
    const hint = el("button", "focus-hidden");
    hint.append(el("b", null, String(total)), el("span", "long", " hidden in other focuses"), el("span", "short", " hidden"));
    hint.title = `${hidden.map(([k, one, many]) => `${f.hidden[k]} ${f.hidden[k] === 1 ? one : many}`).join(", ")} in other focuses: tap for All`;
    hint.onclick = () => chooseFocus(ALL);
    parts.push(hint);
  }
  bar.replaceChildren(...parts);
}

// ── live connection
function showPair() {
  $("pair").hidden = false;
}

let backoff = 500;
let boot = null; // which start of the server this page came from
let socket = null; // the live connection, which a focus switch is sent down
let placed = false; // the place the page opened on is in Recent
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = (socket = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}${focusQuery("&")}`));
  ws.onopen = () => {
    backoff = 500;
    $("dot").classList.add("on");
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "state") {
      // A server started since this page loaded may serve a newer page: every device open on it takes that one.
      if (boot && msg.boot && msg.boot !== boot) return location.reload();
      boot = msg.boot || boot;
      receiveState(msg);
      readOpened();
      render();
      if (!placed) remember(placeHere());
      placed = true;
    }
    // A read started or ended. One that changed nothing pushes no state, so its time comes with the clock.
    if (msg.type === "clock" && state) {
      state.snapshot.generatedAt = msg.generatedAt;
      showReadAt(msg.generatedAt);
      setClock(msg.clock);
    }
  };
  ws.onclose = () => {
    $("dot").classList.remove("on");
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, changing ? 1_000 : 10_000); // a restart is back within seconds: keep asking
  };
}

if (!token) showPair();
else connect();
$("home").onclick = () => navigate("");
$("mode-moves").onclick = () => navigate("");
$("mode-factory").onclick = () => navigate(factoryHash());
window.addEventListener("hashchange", () => (numberEntry(), applyRoute())); // a link, a typed address, Back and Forward
window.addEventListener("popstate", numberEntry); // Back or Forward to an entry with the same address
firstEntry();
$("back").onclick = goBack;
$("forward").onclick = goForward;
$("jump-open").onclick = () => openJump();
$("tools-open").onclick = () => openJump("tools");
$("jump-kbd").textContent = IS_MAC ? "⌘K" : "Ctrl K";
$("jump-open").title = `Jump to a ticket, tool or view (${IS_MAC ? "⌘K" : "Ctrl+K"})`;
// Elsewhere Ctrl+- zooms out, and the browser's own Alt+← and Alt+→ already step through the same places.
$("back").title = `Back (${IS_MAC ? "⌃-" : "Alt+←"})`;
$("forward").title = `Forward (${IS_MAC ? "⌃⇧-" : "Alt+→"})`;
// ⌘K (Ctrl+K elsewhere) opens Jump to…; on a Mac ⌃- goes back and ⌃⇧- forward, as in an editor. A Mac's ⌃K is left
// to text boxes, where it deletes to the end of the line. The overlay keeps its own keys.
document.addEventListener("keydown", (e) => {
  if (e.altKey) return;
  if (commandKey(e) && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    return openJump();
  }
  if (IS_MAC && e.ctrlKey && !e.metaKey && e.code === "Minus") {
    e.preventDefault();
    if (e.shiftKey) goForward();
    else goBack();
  }
});
WIDE.addEventListener("change", () => render()); // turned, or resized across where the picture stops fitting
window.addEventListener("godseye", () => render()); // factory.js is a module: it can arrive after the first state
$("refresh").onclick = refreshNow;
window.addEventListener("resize", fitHeader);

// ── theme: follows the system until this device picks one. applyTheme is in index.html, where it first runs before anything is drawn.
const THEMES = ["system", "light", "dark"]; // the order the button steps through
// The button's name, its tooltip and the toast all say it the same way.
function showTheme() {
  const said = `Theme: ${applyTheme()}`;
  $("theme").setAttribute("aria-label", said);
  $("theme").title = said;
  return said;
}
// False when the browser won't store it: storage can be turned off, or full. Then no choice is kept at all,
// not even an older one, so the page follows the system and can say so.
function saveTheme(choice) {
  try {
    if (choice === "system") localStorage.removeItem("work-theme");
    else localStorage.setItem("work-theme", choice);
    return true;
  } catch {
    try { localStorage.removeItem("work-theme"); } catch {}
    return false;
  }
}
$("theme").onclick = () => {
  const next = THEMES[(THEMES.indexOf(document.documentElement.dataset.themeChoice) + 1) % THEMES.length];
  const saved = saveTheme(next);
  const said = showTheme();
  if (saved) toast(said);
  else toast("This browser won't keep a theme, so it follows the system", true);
};
matchMedia("(prefers-color-scheme: light)").addEventListener("change", showTheme);
showTheme();
// iPad suspends pages: reconnect promptly when it comes back.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state) api(`/api/state${focusQuery("?")}`).then((s) => s.snapshot && (receiveState(s), render()));
});

// ── keep the screen on while the dashboard is open (needs HTTPS: work serve --host tailscale-https).
// iOS releases the lock whenever the app goes to the background, so take it again on return or on a tap.
let wakeLock = null;
async function keepAwake() {
  const awake = $("awake");
  if (!("wakeLock" in navigator)) {
    awake.textContent = "";
    awake.title = "Can't keep the screen on over plain http: use work serve --host tailscale-https";
    return;
  }
  if (document.hidden || (wakeLock && !wakeLock.released)) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    awake.textContent = "☀";
    awake.title = "Keeping the screen on";
    wakeLock.addEventListener("release", () => (awake.textContent = ""));
  } catch {
    awake.textContent = ""; // e.g. Low Power Mode: the iPad says no
  }
}
keepAwake();
document.addEventListener("visibilitychange", keepAwake);
document.addEventListener("pointerdown", keepAwake);

// Keep "waiting 12m" and "3m ago" current between updates.
setInterval(() => state && !document.hidden && render(), 30_000);
