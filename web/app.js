// whosemove dashboard: renders `work serve` state, taps call its API.
// All data is inserted with textContent: titles and questions come from other people's PRs and tabs.
"use strict";

const BADGE = {
  review: "REVIEW", "review-approved": "REVIEW+", "review-blocked": "REVIEW ⏸", changes: "CHANGES",
  "bot-changes": "BOT", ci: "CI", agent: "AGENT", merge: "MERGE", stale: "STALE", waiting: "WAITING", retarget: "RETARGET", conflicts: "CONFLICTS",
};

// ── token: arrives once in the URL fragment (never sent to the server), then lives in localStorage
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
if (hashToken) {
  localStorage.setItem("work-token", hashToken);
  history.replaceState(null, "", location.pathname);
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
let featureView = null; // name of the feature shown under the header, or null
let selectedCard = null; // key of the feature card tapped: its blockers and dependants light up

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) showPair();
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  return data;
}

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

// ── other tools (config "tools"): a tab shows one under this header, a button opens one on its own
const upTools = (link) => (state?.tools ?? []).filter((t) => t.up && (!link || t.links[link]));

// target: {} for its home page, { agent } or { pr, repo } for the page about that agent or PR.
async function openTool(t, target = {}) {
  const r = await api("/api/tool", { tool: t.id, ...target });
  if (!r.ok) return toast(r.error, true);
  const src = LOCAL ? r.url : r.proxied;
  if (!src) {
    const m = await api("/api/tool", { tool: t.id, ...target, onMac: true });
    return toast(m.ok ? m.note || `Opened ${t.name} on your Mac` : m.error, !m.ok);
  }
  if (t.show === "tab") showTool(t.id, src);
  else window.open(src, `whosemove-${t.id}`);
}

function showTool(id, src) {
  const f = $("tool-frame");
  if (src && f.src !== src) f.src = src;
  toolView = id;
  featureView = null;
  $("feature-view").hidden = true;
  $("tool-view").hidden = false;
  document.querySelector("main").hidden = true;
  renderTools();
}

// The tool stays loaded behind the dashboard, so going back to it is instant.
function showDashboard() {
  toolView = null;
  featureView = null;
  $("tool-view").hidden = true;
  $("feature-view").hidden = true;
  document.querySelector("main").hidden = false;
  renderTools();
}

function renderTools() {
  const features = (state?.snapshot.features ?? []).map((f) => {
    const b = el("button", `tool-tab feature${featureView === f.name ? " active" : ""}`, f.name);
    b.onclick = () => (featureView === f.name ? showDashboard() : showFeature(f.name));
    return b;
  });
  const tabs = upTools().map((t) => {
    const b = el("button", `tool-tab${t.show === "tab" ? "" : " external"}${toolView === t.id ? " active" : ""}`, t.show === "tab" ? t.name : `${t.name} ↗`);
    b.onclick = () => (toolView === t.id ? showDashboard() : openTool(t));
    return b;
  });
  if (toolView && !tabs.length) showDashboard();
  $("tools").replaceChildren(...features, ...tabs);
  $("tools").hidden = !features.length && !tabs.length;
  $("home").classList.toggle("away", !!toolView || !!featureView);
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
function counter(label, n, hot, onTap) {
  const active = filter?.label === label;
  const c = el("button", `counter${hot && n ? " hot" : ""}${n ? "" : " zero"}${active ? " active" : ""}`);
  c.append(el("b", null, String(n)), el("span", null, label));
  c.disabled = !n && !active;
  c.onclick = () => {
    if (toolView) showDashboard();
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
  const needs = (label, ks) => counter(label, kinds(ks), false, () => toggleFilter({ label, kinds: ks }, "needs-h"));
  $("counters").replaceChildren(
    counter("Agents waiting", waiting.length, true, () => {
      const id = state.agents?.waiting[0];
      const first = (id && waiting.find((s) => sessionId(s) === id)) ?? waiting[0];
      if (first) openAgent(first);
    }),
    needs("Reviews", ["review", "review-blocked"]),
    needs("CI red", ["ci"]),
    needs("Changes", ["changes", "bot-changes", "retarget", "conflicts"]),
    needs("To merge", ["merge"]),
    counter("On reviewers", snap.myPrs.filter((p) => p.waitingOn === "reviewers").length, false, () =>
      toggleFilter({ label: "On reviewers", prs: "reviewers" }, "prs-h"),
    ),
  );
}

// "Needs you · CI red ✕": shows what the list is narrowed to, tap to clear.
function heading(id, base, active) {
  const h = $(id);
  h.replaceChildren(base);
  if (!active) return;
  const clear = el("button", "clear-filter", `${filter.label} ✕`);
  clear.onclick = () => toggleFilter(filter);
  h.append(" · ", clear);
}

// "12m", "3h", "2d": how long ago an ISO time was.
function since(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

function agentTile(s, quiet = false) {
  const archived = !!s.app?.archived;
  const badge = archived ? "ARCHIVED" : s.waiting ? "WAITING" : s.state === "finished" ? "DONE" : quiet ? "QUIET" : "WORKING";
  const t = el("button", `tile${s.waiting ? " waiting" : ""}${quiet ? " idle" : ""}${archived ? " archived" : ""}`);
  const top = el("div", "top");
  top.append(el("span", "badge", badge), el("span", "title", s.title || s.cwd));
  if (s.app) top.append(el("span", "app", s.app.name));
  else if (s.source === "hook" && !s.workspaceRef) top.append(el("span", "app", "outside cmux"));
  if (s.updatedAt) {
    const ago = since(s.updatedAt);
    top.append(el("span", "when", s.waiting ? `waiting ${ago}` : ago === "now" ? "just now" : `${ago} ago`));
  }
  t.append(top);
  if (s.question) t.append(el("div", "q", s.question));
  else t.append(el("div", "sub", [s.itemKey, s.cwd.replace(/^\/Users\/[^/]+/, "~")].filter(Boolean).join(" · ")));
  if (s.hookSessionId) {
    const chips = toolChips("agent", { agent: sessionId(s) });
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
  const tiles = [...pick(g.waiting).map((s) => agentTile(s)), ...pick(g.active).map((s) => agentTile(s))];
  const quiet = pick(g.quiet);
  if (quiet.length) {
    const fold = el("button", "fold", `${showQuiet ? "▾" : "▸"} Quiet (${quiet.length}): no activity for ${quietFor(state.quietAfterMinutes ?? 60)}`);
    fold.onclick = () => {
      showQuiet = !showQuiet;
      render();
    };
    tiles.push(fold, ...(showQuiet ? quiet.map((s) => agentTile(s, true)) : []));
  }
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
  const t = el("button", `tile k-${n.kind}${canAgent || pr ? " has-chip" : ""}`);
  const top = el("div", "top");
  top.append(el("span", "badge", BADGE[n.kind] ?? n.kind.toUpperCase()), el("span", "key", itemName(n.itemKey)));
  t.append(top, el("div", "sub", n.summary), el("div", "sub", n.detail), el("div", "dest", destination(n)));
  const target = prNumber(n.links?.pr) ? `pr:${prNumber(n.links.pr)}` : n.itemKey;
  t.onclick = () => go(target);
  const chips = el("div", "chips");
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

// Merging can't be undone, so it takes a second tap, like starting a new agent.
// Two taps, like merge: it changes the PR on the code host.
function retargetChip(pr) {
  const label = `↪ Retarget to ${pr.defaultBranch}`;
  const chip = el("span", "row-chip retarget", label);
  let armed;
  chip.onclick = async (e) => {
    e.stopPropagation();
    if (!armed) {
      chip.textContent = "Tap again to retarget";
      chip.classList.add("armed");
      armed = setTimeout(() => {
        armed = undefined;
        chip.textContent = label;
        chip.classList.remove("armed");
      }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    toast(`Retargeting #${pr.number}…`);
    const r = await api("/api/retarget", { pr: pr.number, repo: pr.repo });
    toast(r.ok ? `#${pr.number} now merges into ${r.base}` : r.error ?? "Couldn't retarget it", !r.ok);
    chip.textContent = r.ok ? `Into ${r.base}` : label;
    chip.classList.remove("armed");
  };
  return chip;
}

function mergeChip(pr) {
  const chip = el("span", "row-chip merge", "Squash & merge");
  let armed;
  chip.onclick = async (e) => {
    e.stopPropagation();
    if (!armed) {
      chip.textContent = "Tap again to merge";
      chip.classList.add("armed");
      armed = setTimeout(() => {
        armed = undefined;
        chip.textContent = "Squash & merge";
        chip.classList.remove("armed");
      }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    toast(`Merging #${pr.number}…`);
    const r = await api("/api/merge", { pr: pr.number, repo: pr.repo });
    const done = { merged: `Merged #${pr.number}`, queued: `#${pr.number} joined the merge queue`, pending: `GitHub is still merging #${pr.number}` };
    toast(r.ok ? done[r.outcome] ?? `Merged #${pr.number}` : r.error ?? "Couldn't merge it", !r.ok);
  };
  return chip;
}

function renderNeeds(snap) {
  const needs = snap.needs
    .filter((n) => n.kind !== "agent" && n.kind !== "stale")
    .filter((n) => !filter?.kinds || filter.kinds.includes(n.kind));
  heading("needs-h", "Needs you", !!filter?.kinds);
  $("needs").replaceChildren(...(needs.length ? needs.map(needTile) : [el("div", "empty", "Nothing needs you. Nice.")]));
}

function renderPrs(snap) {
  heading("prs-h", "Your PRs", !!filter?.prs);
  const rows = snap.myPrs.filter((p) => !filter?.prs || p.waitingOn === filter.prs).map((p) => {
    const depth = p.stack?.depth ?? 0;
    // A queued PR is as good as merged: its CI belongs to the queue, so it neither goes red nor offers anything to do.
    const queued = !!p.pr.inMergeQueue;
    const failing = !queued && (p.pr.ci === "FAILURE" || p.pr.ci === "ERROR");
    const conflicts = !queued && p.pr.mergeState === "DIRTY";
    const t = el("button", `tile${p.stack ? " in-stack" : ""}${depth ? " stacked" : ""}${p.ready ? " ready" : ""}${failing ? " failing" : ""}${conflicts ? " conflicts" : ""}${queued ? " queued" : ""}${p.pr.openThreads ? " threads" : ""}`);
    if (depth) t.style.marginLeft = `${Math.min(depth, 4) * 28}px`;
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
      const chip = el("span", `row-chip${agent.waiting ? " waiting" : ""}${agents.length > 1 ? " several" : ""}`, agentLabel(agents, agent.waiting ? "Agent waiting" : "Agent"));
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
    if (snap.items.find((i) => i.key === p.itemKey)?.worktrees.length) t.append(...toolChips("worktree", { pr: p.pr.number, repo: p.pr.repo }));
    if (failing && state.can?.rerun) t.append(rerunChip(p.pr));
    if (p.pr.belowMerged && state.can?.retarget) t.append(retargetChip(p.pr));
    if (p.ready && state.can?.merge) t.append(mergeChip(p.pr));
    return t;
  });
  $("prs").replaceChildren(...(rows.length ? rows : [el("div", "empty", "No open PRs.")]));
}

// ── a feature: its tickets in waves, each card coloured by where its work is
const LINE_LABEL = { done: "Done", "needs-you": "Needs you", "in-review": "In review", building: "Building", ready: "Ready", blocked: "Blocked" };

function showFeature(name) {
  toolView = null;
  featureView = name;
  selectedCard = null;
  $("feature-view").replaceChildren(); // a different board starts at its first wave
  $("tool-view").hidden = true;
  document.querySelector("main").hidden = true;
  $("feature-view").hidden = false;
  renderFeature();
  renderTools();
}

// Every ticket a card waits on, however far back, and every ticket waiting on it.
function relatedCards(f, key) {
  const byKey = new Map(f.cards.map((c) => [c.key, c]));
  const walk = (start, next) => {
    const seen = new Set();
    const visit = (k) => {
      for (const n of next(byKey.get(k)) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        visit(n);
      }
    };
    visit(start);
    return seen;
  };
  return { up: walk(key, (c) => c?.blockedBy), down: walk(key, (c) => c?.blocks) };
}

function linkChip(cls, text, url) {
  const a = el("a", cls, text);
  if (url) Object.assign(a, { href: url, target: "_blank", rel: "noopener" });
  a.onclick = (e) => e.stopPropagation();
  return a;
}

function featureCard(c, groups, rel) {
  const cls = ["fcard", `s-${c.state}`];
  if (c.critical) cls.push("critical");
  if (rel) cls.push(c.key === selectedCard ? "selected" : rel.up.has(c.key) ? "upstream" : rel.down.has(c.key) ? "downstream" : "dim");
  const g = groups.indexOf(c.group);
  if (g >= 0) cls.push(`g${g % 4}`);
  const card = el("div", cls.join(" "));
  card.dataset.key = c.key;
  const top = el("div", "fcard-top");
  top.append(linkChip("fkey", c.key, c.url), el("span", "fstate", LINE_LABEL[c.state]));
  card.append(top, el("div", "ftitle", c.title));
  if (c.waitingOn.length && c.state !== "done") card.append(el("div", "fwait", `waits on ${c.waitingOn.join(", ")}`));
  const chips = el("div", "fchips");
  for (const p of c.prs) chips.append(linkChip(`row-chip pr ci-${String(p.ci ?? "none").toLowerCase()}`, `#${p.number}`, p.url));
  for (const s of c.sessions) {
    const a = el("span", `row-chip${s.waiting ? " waiting" : ""}`, s.waiting ? "Agent waiting" : "Agent");
    a.onclick = (e) => {
      e.stopPropagation();
      openAgent(s);
    };
    chips.append(a, ...toolChips("agent", { agent: sessionId(s) }));
  }
  if (chips.childElementCount) card.append(chips);
  card.onclick = () => {
    selectedCard = selectedCard === c.key ? null : c.key;
    renderFeature();
  };
  return card;
}

function renderFeature() {
  if (!featureView) return;
  const f = (state.snapshot.features ?? []).find((x) => x.name === featureView);
  if (!f) return showDashboard();
  if (selectedCard && !f.cards.some((c) => c.key === selectedCard)) selectedCard = null;
  const total = f.cards.length;
  const head = el("div", "feature-head");
  const bar = el("div", "progress");
  const fill = el("span");
  fill.style.width = `${total ? Math.round((100 * f.counts.done) / total) : 0}%`;
  bar.append(fill);
  const counts = el("div", "feature-counts");
  for (const s of ["needs-you", "in-review", "building", "ready", "blocked"]) {
    if (f.counts[s]) counts.append(el("span", `count s-${s}`, `${f.counts[s]} ${LINE_LABEL[s].toLowerCase()}`));
  }
  if (f.criticalPath.length) counts.append(el("span", "count critical", `critical path: ${f.criticalPath.join(" → ")}`));
  head.append(el("h2", null, f.name), el("div", "feature-done", `${f.counts.done} of ${total} done`), bar, counts);
  const groups = [...new Set(f.cards.map((c) => c.group).filter(Boolean))].sort();
  if (groups.length) {
    const legend = el("div", "feature-legend");
    groups.forEach((g, i) => legend.append(el("span", `legend g${i % 4}`, g)));
    head.append(legend);
  }
  const warn = el("ul", "feature-warn");
  for (const w of f.warnings) warn.append(el("li", null, w));
  warn.hidden = !f.warnings.length;
  const rel = selectedCard ? relatedCards(f, selectedCard) : null;
  const board = el("div", "waves");
  const last = Math.max(0, ...f.cards.map((c) => c.wave));
  for (let w = 1; w <= last; w++) {
    const cards = f.cards.filter((c) => c.wave === w);
    const h = el("h3", null, `Wave ${w}`);
    h.append(el("span", null, `${cards.filter((c) => c.state === "done").length}/${cards.length}`));
    const col = el("section", "wave");
    col.append(h, ...cards.map((c) => featureCard(c, groups, rel)));
    board.append(col);
  }
  // A live update rebuilds the board: keep the reader where they had scrolled to.
  const { scrollLeft = 0, scrollTop = 0 } = $("feature-view").querySelector(".waves") ?? {};
  $("feature-view").replaceChildren(head, warn, board);
  Object.assign(board, { scrollLeft, scrollTop });
}

function render() {
  if (!state) return;
  const snap = state.snapshot;
  renderCounters(snap);
  renderAgents(snap);
  renderNeeds(snap);
  renderPrs(snap);
  renderFeature();
  renderUpdate(state.update);
  renderTools();
  $("updated").textContent = new Date(snap.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (openSession) updateInboxHeader();
  const waiting = snap.sessions.filter((s) => s.waiting).length;
  document.title = waiting ? `(${waiting}) whosemove` : "whosemove";
}

// A newer version: install it, or (already installed) restart the server, which serves the version it started with.
function renderUpdate(u) {
  const b = $("update");
  b.hidden = !u;
  if (!u) return;
  const n = u.behind === 1 ? "1 new commit" : `${u.behind} new commits`;
  b.textContent = u.kind === "restart" ? "⬆ Restart work serve" : "⬆ Update";
  b.onclick = () => toast(u.kind === "restart"
    ? "work was updated: on your Mac, stop work serve (Ctrl+C) and run it again"
    : `${n}: on your Mac, run work update, then restart work serve`);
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

// ── live connection
function showPair() {
  $("pair").hidden = false;
}

let backoff = 500;
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
  ws.onopen = () => {
    backoff = 500;
    $("dot").classList.add("on");
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "state") {
      state = msg;
      render();
    }
  };
  ws.onclose = () => {
    $("dot").classList.remove("on");
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 10_000);
  };
}

if (!token) showPair();
else connect();
$("home").onclick = showDashboard;
// iPad suspends pages: reconnect promptly when it comes back.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state) api("/api/state").then((s) => s.snapshot && ((state = s), render()));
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
