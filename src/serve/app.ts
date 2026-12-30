import type { ServerWebSocket } from "bun";
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GoResult } from "../actions";
import { isAppUrl } from "../adapters/apps";
import type { Wired } from "../collect";
import type { MergeOutcome, PastSession } from "../adapters/types";
import type { PullRequest, Session, Snapshot } from "../types";
import type { Changes, ServeUpdate } from "../update";
import type { ReadClock } from "./refresh";
import { agentLink, openCommand, prWorktree, proxiedPath, sessionLink, ticketLink, worktreeLink, type ToolInfo, type ToolsConfig } from "./tools";

/** Keys the dashboard may press in an agent's terminal. Nothing that quits apps or switches windows. */
export const KEYS = ["enter", "escape", "up", "down", "left", "right", "tab", "shift+tab", "backspace", "ctrl+c"];
export const MAX_TEXT = 4000;

/** Files the dashboard is served from: request path → file in webDir (or assets). Nothing else is readable. */
const STATIC: Record<string, { file: string; type: string; dir: "web" | "assets" }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8", dir: "web" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8", dir: "web" },
  "/factory.js": { file: "factory.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/factory-layout.js": { file: "factory-layout.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/orbit.js": { file: "orbit.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/orbit-layout.js": { file: "orbit-layout.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/pinch.js": { file: "pinch.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/jump.js": { file: "jump.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/jump-rank.js": { file: "jump-rank.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/navigator.js": { file: "navigator.js", type: "text/javascript; charset=utf-8", dir: "web" },
  "/factory.css": { file: "factory.css", type: "text/css; charset=utf-8", dir: "web" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json", dir: "web" },
  "/icon-256.png": { file: "icon-256.png", type: "image/png", dir: "assets" },
  "/favicon.ico": { file: "icon-256.png", type: "image/png", dir: "assets" }, // a browser asks for this whatever the page says
  "/icon-512.png": { file: "icon-512.png", type: "image/png", dir: "assets" },
};

export interface ServeDeps {
  token: string;
  snapshot(): Snapshot;
  /** Need kinds that have a playbook, so the dashboard only offers "start agent" where it works. */
  playbookKinds: string[];
  go(target: string, opts: { session: boolean; forceNew: boolean }): Promise<GoResult | { ok: false; error: string }>;
  sessions: Wired<"sessions">;
  /** Opens a URL on this computer (only ever one taken from the snapshot). */
  /** Opens a link on the Mac; resolves to a note for the person when it couldn't do it the best way. */
  openUrl(url: string): Promise<string | undefined | void>;
  /** Runs a tool's own `open` command line on this computer. */
  runOpen(line: string): Promise<void>;
  /** Squash-merges one of your PRs, when the code host can; absent, the dashboard offers no merge button. */
  mergePr?(pr: PullRequest): Promise<{ ok: true; outcome: MergeOutcome } | { ok: false; reason: string }>;
  /** Reruns a PR's failed CI, when the code host can; absent, the dashboard offers no rerun button. */
  rerunCi?(pr: PullRequest): Promise<{ ok: true; runs: number } | { ok: false; reason: string }>;
  /** Points a PR whose stack below has merged at the default branch, when the code host can; absent, no retarget button. */
  retargetPr?(pr: PullRequest): Promise<{ ok: true; base: string } | { ok: false; reason: string }>;
  /** Called after an action that may have changed sessions. */
  changed(): void;
  /**
   * Reads every source again now, features included, or just the feature named; resolves to the new snapshot's
   * time, and rejects when the read failed (for a feature, with that feature's own error). Absent, the dashboard
   * offers no Refresh now.
   */
  refreshNow?(feature?: string): Promise<string>;
  /** Asks GitHub now for a newer version, as Refresh is pressed, sharing a check already running. */
  checkVersion?(): Promise<void>;
  /** When the timed reads come next, and what is being read now; absent, the Refresh button shows neither. */
  clock?(): ReadClock;
  /** Called when a client asks for the state over HTTP, so a server paused for want of a dashboard catches up. */
  looked?(): void;
  /** A newer version to install, or a restart to pick up one already installed. */
  update?(): ServeUpdate | null;
  /**
   * Restarts this server in place, once the reply is on its way; throws when no replacement could be started.
   * Absent, the dashboard only says how to by hand.
   */
  restart?(): void;
  /** Installs the newest version, as `work update` does; resolves to whether there was one, and rejects with why not. */
  updateNow?(): Promise<boolean>;
  /** What changed in the version this server serves since the one before it, for the dashboard to show once. */
  whatsNew?: ({ version: string } & Changes) | null;
  /** Different for every start of the server: a page that sees it change is talking to a new server. */
  boot?: string;
  /** Other local web apps (config "tools"): which are up, and where the pass-through for remote ones answers. */
  tools?: { config: ToolsConfig; list(): ToolInfo[]; proxyOrigin?: string };
  /** The past sessions last read, with where a session viewer finds each: kept here, never sent to the page. */
  history?(): PastSession[];
  /** Minutes without activity before a non-waiting agent folds into "quiet" (config serve.quietAfterMinutes). */
  quietAfterMinutes?: number;
  /** Whether a factory's page offers the Orbit chart (config serve.orbit). */
  orbit?: boolean;
  /** The focuses (config "focus"), in config order, the one a page opens on, and the snapshot as one shows it. Absent: no switcher. */
  focus?: { names: string[]; default?: string; view(snap: Snapshot, name: string): Snapshot };
  webDir: string;
  assetsDir: string;
  /** The page's files as read when the server started (see loadStatic), so page and API are always the same version. */
  files?: Map<string, Uint8Array<ArrayBuffer>>;
}

/**
 * Reads the dashboard's files once. Serving these rather than the files on disk means that after an update
 * the tablet keeps the page that matches this running server, until it is restarted.
 */
export function loadStatic(webDir: string, assetsDir: string): Map<string, Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [route, f] of Object.entries(STATIC)) {
    const path = join(f.dir === "web" ? webDir : assetsDir, f.file);
    if (existsSync(path)) files.set(route, new Uint8Array(readFileSync(path)));
  }
  return files;
}

/** A PR in the snapshot by number: yours, one in your items, or one waiting for your review. */
export function prUrl(snap: Snapshot, number: unknown): string | undefined {
  if (typeof number !== "number" || !Number.isInteger(number)) return undefined;
  const prs = [...snap.myPrs.map((m) => m.pr), ...snap.items.flatMap((i) => i.prs), ...snap.reviewRequests];
  return prs.find((p) => p.number === number)?.url;
}

/** The id the dashboard uses for a session: its tab when known, else its workspace, else (outside cmux) the agent's own id. */
export const sessionId = (s: Pick<Session, "surfaceId" | "workspaceRef" | "hookSessionId">) =>
  s.surfaceId ?? (s.workspaceRef || s.hookSessionId || "");

/** Only sessions in the current snapshot can be read, typed into or focused. */
export function findSession(snap: Pick<Snapshot, "sessions">, id: unknown): Session | undefined {
  return typeof id === "string" && id ? snap.sessions.find((s) => sessionId(s) === id) : undefined;
}

export function tokenOk(given: string | null | undefined, token: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Text typed into an agent: printable only (no escape sequences or newlines; Enter is its own key). */
export function cleanText(text: unknown): string | undefined {
  if (typeof text !== "string" || !text || text.length > MAX_TEXT) return undefined;
  return /[\u0000-\u001f\u007f]/.test(text) ? undefined : text;
}

/** Claude Code runs a prompt starting with "!" as a shell command, unreviewed. */
export function isShellShortcut(text: string): boolean {
  return text.trimStart().startsWith("!");
}

/** After this many minutes without a state change, a non-waiting agent folds into "quiet", unless the config says otherwise. */
export const QUIET_AFTER_MINUTES = 60;

export interface AgentGroups {
  /** Waiting on you, longest wait first: a queue, so a fresh question can't bump an old one. */
  waiting: string[];
  /** Working or just finished a turn, most recent first: what you were just doing is on top. */
  active: string[];
  /** No activity for a while, most recent first. */
  quiet: string[];
}

/** The dashboard's agent list, as session ids. Only agents the hook knows, plus any cmux says are waiting. */
export function groupAgents(sessions: Session[], now = Date.now(), quietAfterMinutes = QUIET_AFTER_MINUTES): AgentGroups {
  const at = (s: Session) => (s.updatedAt ? Date.parse(s.updatedAt) : Number.NaN);
  const oldestFirst = (a: Session, b: Session) => (at(a) || Infinity) - (at(b) || Infinity);
  const newestFirst = (a: Session, b: Session) => (at(b) || 0) - (at(a) || 0);
  const agents = sessions.filter((s) => s.source === "hook" || s.waiting);
  const waiting = agents.filter((s) => s.waiting).sort(oldestFirst);
  const rest = agents.filter((s) => !s.waiting);
  const isQuiet = (s: Session) => !(now - at(s) < quietAfterMinutes * 60_000);
  return {
    waiting: waiting.map(sessionId),
    active: rest.filter((s) => !isQuiet(s)).sort(newestFirst).map(sessionId),
    quiet: rest.filter(isQuiet).sort(newestFirst).map(sessionId),
  };
}

/** The focus that is every focus: the whole snapshot, unfiltered. */
export const ALL = "";

/**
 * The focus a page is shown: the one it asked for, "" being All; when it hasn't asked, the server's default. A name the
 * config doesn't have (renamed since the link was made) is All.
 */
export function shownFocus(deps: Pick<ServeDeps, "focus">, asked: string | null | undefined): string {
  const names = deps.focus?.names ?? [];
  const wanted = asked ?? deps.focus?.default ?? ALL;
  return names.includes(wanted) ? wanted : ALL;
}

/**
 * How many of each thing the dashboard lists: the moves under Needs you (agents have their own list, and stale work
 * isn't shown), the agents, your PRs and the factories. app.js lists them by the same rules.
 */
function listed(snap: Snapshot, agents: AgentGroups) {
  return {
    needs: snap.needs.filter((n) => n.kind !== "agent" && n.kind !== "stale").length,
    agents: agents.waiting.length + agents.active.length + agents.quiet.length,
    prs: snap.myPrs.length,
    factories: snap.features.length,
  };
}

/** What the dashboard renders: the snapshot, as the focus asked for shows it, plus what this server can do. */
export function state(deps: Pick<ServeDeps, "snapshot" | "playbookKinds" | "sessions" | "update" | "mergePr" | "rerunCi" | "retargetPr" | "refreshNow" | "clock" | "restart" | "updateNow" | "whatsNew" | "boot" | "tools" | "quietAfterMinutes" | "orbit" | "focus">, asked?: string | null) {
  const a = deps.sessions.adapter;
  const whole = deps.snapshot();
  const focus = shownFocus(deps, asked);
  const snapshot = focus !== ALL && deps.focus ? deps.focus.view(whole, focus) : whole;
  const quietAfterMinutes = deps.quietAfterMinutes ?? QUIET_AFTER_MINUTES;
  const agents = groupAgents(snapshot.sessions, Date.now(), quietAfterMinutes);
  return {
    snapshot,
    agents,
    focus: deps.focus ? { names: deps.focus.names, current: focus, ...hiddenBy(whole, snapshot, agents, quietAfterMinutes) } : null,
    quietAfterMinutes,
    orbit: deps.orbit ?? false,
    playbookKinds: deps.playbookKinds,
    can: { read: !!a.read, send: !!a.send, focus: !!a.focus, merge: !!deps.mergePr, rerun: !!deps.rerunCi, retarget: !!deps.retargetPr, refresh: !!deps.refreshNow, restart: !!deps.restart, update: !!deps.updateNow && !!deps.restart },
    update: deps.update?.() ?? null,
    whatsNew: deps.whatsNew ?? null,
    boot: deps.boot ?? "",
    tools: deps.tools?.list() ?? [],
    clock: deps.clock?.() ?? null,
  };
}

/**
 * What a focus leaves out, so the page can say so rather than let it vanish: how many of each kind, and the factories by
 * name, so a link to one says where it went. All leaves out nothing.
 */
function hiddenBy(whole: Snapshot, shown: Snapshot, shownAgents: AgentGroups, quietAfterMinutes: number) {
  if (whole === shown) return { hidden: { needs: 0, agents: 0, prs: 0, factories: 0 }, hiddenFactories: [] };
  const all = listed(whole, groupAgents(whole.sessions, Date.now(), quietAfterMinutes));
  const left = listed(shown, shownAgents);
  const kept = new Set(shown.features.map((f) => f.name));
  return {
    hidden: { needs: all.needs - left.needs, agents: all.agents - left.agents, prs: all.prs - left.prs, factories: all.factories - left.factories },
    hiddenFactories: whole.features.filter((f) => !kept.has(f.name)).map((f) => f.name),
  };
}

/** What a dashboard's connection keeps: the focus it's shown (ALL for every focus). */
export interface Viewer {
  focus: string;
}

type StateDeps = Parameters<typeof state>[0];
const viewTopic = (focus: string) => `view:${focus}`;
const stateMessage = (deps: StateDeps, focus: string) => JSON.stringify({ type: "state", ...state(deps, focus) });

/** A page asking to be shown another focus. */
const isFocusMessage = (msg: unknown): msg is { type: "focus"; focus: string } =>
  typeof msg === "object" && msg !== null && "type" in msg && msg.type === "focus" && "focus" in msg && typeof msg.focus === "string";

/**
 * A dashboard's live connection. Every page is on "state", for the read clock; and on its focus's own topic, for the
 * state as that focus shows it. A page asks for its focus as it connects (?focus=, "" for All) and switches with a
 * { type: "focus", focus } message. The snapshot is read once, whatever the focuses: each is a filter of it.
 */
export function stateSocket(deps: StateDeps) {
  return {
    viewer: (url: URL): Viewer => ({ focus: shownFocus(deps, url.searchParams.get("focus")) }),
    open(ws: ServerWebSocket<Viewer>) {
      ws.subscribe("state");
      ws.subscribe(viewTopic(ws.data.focus));
      ws.send(stateMessage(deps, ws.data.focus));
    },
    message(ws: ServerWebSocket<Viewer>, raw: string | Buffer) {
      let msg: unknown;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!isFocusMessage(msg)) return;
      ws.unsubscribe(viewTopic(ws.data.focus));
      ws.data.focus = shownFocus(deps, msg.focus);
      ws.subscribe(viewTopic(ws.data.focus));
      ws.send(stateMessage(deps, ws.data.focus));
    },
    /** Sends each focus that a page is on its state now. */
    publish(server: { publish(topic: string, data: string): unknown; subscriberCount(topic: string): number }) {
      for (const focus of [ALL, ...(deps.focus?.names ?? [])]) {
        if (server.subscriberCount(viewTopic(focus))) server.publish(viewTopic(focus), stateMessage(deps, focus));
      }
    },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const bearer = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;

/** HTTP routes. WebSocket upgrades are handled by the caller (they need the Bun server). */
export async function handle(req: Request, deps: ServeDeps): Promise<Response> {
  const url = new URL(req.url);
  const file = STATIC[url.pathname];
  if (req.method === "GET" && file) {
    const headers = { "content-type": file.type, "cache-control": "no-cache" };
    const loaded = deps.files?.get(url.pathname);
    if (loaded) return new Response(loaded, { headers });
    const path = join(file.dir === "web" ? deps.webDir : deps.assetsDir, file.file);
    if (!existsSync(path)) return fail(404, "not found");
    return new Response(Bun.file(path), { headers });
  }
  if (!url.pathname.startsWith("/api/")) return fail(404, "not found");
  if (!tokenOk(bearer(req), deps.token)) return fail(401, "missing or wrong token");

  const route = `${req.method} ${url.pathname}`;
  try {
    switch (route) {
      case "GET /api/state":
        deps.looked?.();
        return json(state(deps, url.searchParams.get("focus")));

      // Reads every source now, or with { feature }, just that feature (one the config names). A feature whose
      // source failed is a 502 with its error. Every source is read when Refresh is pressed, so GitHub is asked for a
      // new version then too.
      case "POST /api/refresh": {
        if (!deps.refreshNow) return fail(501, "this server can't refresh on demand");
        const { feature } = await body(req);
        if (feature === undefined) {
          void deps.checkVersion?.().catch(() => {}); // alongside the read, which never waits on it or fails with it
          return json({ ok: true, generatedAt: await deps.refreshNow() });
        }
        if (typeof feature !== "string") return fail(400, "feature must be a factory's name");
        if (!deps.snapshot().features.some((f) => f.name === feature)) return fail(404, "no such factory");
        try {
          return json({ ok: true, generatedAt: await deps.refreshNow(feature) });
        } catch (e) {
          return fail(502, (e as Error).message);
        }
      }

      case "POST /api/go": {
        const b = await body(req);
        if (typeof b.target !== "string" || !b.target) return fail(400, "target is required");
        const r = await deps.go(b.target, { session: b.session === true, forceNew: b.new === true });
        deps.changed();
        return json(r, r.ok ? 200 : 422);
      }

      case "GET /api/screen": {
        const s = findSession(deps.snapshot(), url.searchParams.get("session"));
        if (!s) return fail(404, "no such session");
        if (s.source !== "hook" || !s.surfaceId) return fail(403, "only agent sessions can be read");
        const read = deps.sessions.adapter.read;
        if (!read) return fail(501, "this sessions adapter can't read sessions");
        const lines = Math.min(Math.max(Number(url.searchParams.get("lines")) || 60, 5), 300);
        return json({ ok: true, text: await read(s.workspaceRef, deps.sessions.ctx, s.surfaceId, lines) });
      }

      case "POST /api/restart":
        if (!deps.restart) return fail(501, "this server can't restart itself");
        deps.restart();
        return json({ ok: true });

      // What `work update` does, then a restart into the new version. Nothing new is no failure, and no restart.
      case "POST /api/update": {
        if (!deps.updateNow || !deps.restart) return fail(501, "this server can't update itself");
        let updated: boolean;
        try {
          updated = await deps.updateNow();
        } catch (e) {
          return fail(409, (e as Error).message);
        }
        if (updated) deps.restart();
        return json({ ok: true, updated });
      }

      case "POST /api/send": {
        const b = await body(req);
        const s = findSession(deps.snapshot(), b.session);
        if (!s) return fail(404, "no such session");
        // Only agent tabs the hook recorded: a plain workspace is just a shell.
        if (s.source !== "hook" || !s.surfaceId) return fail(403, "only agent sessions can be typed into");
        const send = deps.sessions.adapter.send;
        if (!send) return fail(501, "this sessions adapter can't type into sessions");
        if (b.key !== undefined) {
          if (typeof b.key !== "string" || !KEYS.includes(b.key)) return fail(400, `key must be one of ${KEYS.join(", ")}`);
          await send(s.workspaceRef, deps.sessions.ctx, s.surfaceId, { key: b.key });
        } else {
          const text = cleanText(b.text);
          if (!text) return fail(400, `text must be 1 to ${MAX_TEXT} printable characters`);
          if (isShellShortcut(text)) return fail(400, 'replies can\'t start with "!": Claude Code would run it as a shell command');
          await send(s.workspaceRef, deps.sessions.ctx, s.surfaceId, { text });
          if (b.submit === true) await send(s.workspaceRef, deps.sessions.ctx, s.surfaceId, { key: "enter" });
        }
        deps.changed();
        return json({ ok: true });
      }

      // Open a PR itself, whatever its item's next move is. Only PRs in the snapshot: never an arbitrary URL.
      case "POST /api/open": {
        const url = prUrl(deps.snapshot(), (await body(req)).pr);
        if (!url) return fail(404, "no such PR");
        const note = await deps.openUrl(url);
        return json({ ok: true, url, ...(note && { note }) });
      }

      case "POST /api/merge": {
        const b = await body(req);
        // Only a PR of yours that is ready right now, matched on repo and number (numbers repeat across repos).
        const p = deps.snapshot().myPrs.find((m) => m.pr.number === b.pr && m.pr.repo === b.repo);
        if (!p) return fail(404, "no such PR of yours");
        if (!p.ready) return fail(409, `not ready to merge: ${p.status}`);
        if (!deps.mergePr) return fail(501, "this code host can't merge");
        const r = await deps.mergePr(p.pr);
        if (!r.ok) return fail(409, `Not merged: ${r.reason}`);
        return json({ ok: true, url: p.pr.url, outcome: r.outcome });
      }

      case "POST /api/rerun": {
        const b = await body(req);
        const p = deps.snapshot().myPrs.find((m) => m.pr.number === b.pr && m.pr.repo === b.repo);
        if (!p) return fail(404, "no such PR of yours");
        if (p.pr.ci !== "FAILURE" && p.pr.ci !== "ERROR") return fail(409, "its CI isn't failing");
        if (!deps.rerunCi) return fail(501, "this code host can't rerun CI");
        const r = await deps.rerunCi(p.pr);
        if (!r.ok) return fail(409, `Not rerun: ${r.reason}`);
        return json({ ok: true, runs: r.runs });
      }

      case "POST /api/retarget": {
        const b = await body(req);
        const p = deps.snapshot().myPrs.find((m) => m.pr.number === b.pr && m.pr.repo === b.repo);
        if (!p) return fail(404, "no such PR of yours");
        if (!p.pr.belowMerged) return fail(409, "the PR below it hasn't merged");
        if (!deps.retargetPr) return fail(501, "this code host can't retarget a PR");
        const r = await deps.retargetPr(p.pr);
        if (!r.ok) return fail(409, `Not retargeted: ${r.reason}`);
        return json({ ok: true, base: r.base });
      }

      // A tool's page for an agent, a PR's worktree, a past session on a factory's ticket, a factory's ticket, or its home page. Built here from the config and the snapshot,
      // never taken from the request. onMac opens it on this computer instead of handing it to the page.
      case "POST /api/tool": {
        const b = await body(req);
        const tools = deps.tools;
        const tool = typeof b.tool === "string" && tools ? tools.config[b.tool] : undefined;
        if (!tools || !tool) return fail(404, "no such tool");
        let url: string | undefined = tool.url + "/";
        if (b.agent !== undefined) {
          const s = findSession(deps.snapshot(), b.agent);
          url = s && agentLink(tool, s);
          if (!url) return fail(404, `${tool.name ?? b.tool} has no page for that agent`);
        } else if (b.pr !== undefined) {
          const w = typeof b.repo === "string" && typeof b.pr === "number" ? prWorktree(deps.snapshot(), b.repo, b.pr) : undefined;
          url = w && worktreeLink(tool, w);
          if (!url) return fail(404, w ? `${tool.name ?? b.tool} has no page for worktrees` : "that PR has no worktree here");
        } else if (b.session !== undefined) {
          // Only a past session the snapshot lists on that factory's ticket: the folder in the link is the history's.
          const card = deps.snapshot().features.find((f) => f.name === b.feature)?.cards.find((c) => c.key === b.ticket);
          const past = card?.pastSessions.find((p) => p.id === b.session);
          // A session found in two folders opens in the one written last, as the ticket lists it.
          const s = past && deps.history?.().filter((h) => h.sessionId === past.id).sort((a, b) => b.endedAt.localeCompare(a.endedAt))[0];
          url = s && sessionLink(tool, s);
          if (!url) return fail(404, past ? `${tool.name ?? b.tool} has no page for that session` : "no such session on a ticket here");
        } else if (b.ticket !== undefined) {
          // Only a ticket a factory in the snapshot has: the names in the link are the snapshot's, not the request's.
          const feature = deps.snapshot().features.find((f) => f.name === b.feature);
          const card = feature?.cards.find((c) => c.key === b.ticket);
          url = feature && card && ticketLink(tool, { feature: feature.name, key: card.key });
          if (!url) return fail(404, card ? `${tool.name ?? b.tool} has no page for tickets` : "no such ticket in a factory here");
        }
        if (b.onMac === true) {
          const own = openCommand(tool, url);
          const note = own ? await deps.runOpen(own) : await deps.openUrl(url);
          return json({ ok: true, onMac: true, ...(note && { note }) });
        }
        const proxied = tool.remote && tools.proxyOrigin ? tools.proxyOrigin + proxiedPath(tool, b.tool as string, deps.token, url) : undefined;
        return json({ ok: true, url, ...(proxied && { proxied }) });
      }

      case "POST /api/focus": {
        const s = findSession(deps.snapshot(), (await body(req)).session);
        if (!s) return fail(404, "no such session");
        // An agent inside a desktop app opens there, by the link collection built (never one from the request).
        if (s.app) {
          if (!isAppUrl(s.app.url)) return fail(400, `won't open that ${s.app.name} link`);
          await deps.openUrl(s.app.url);
          return json({ ok: true, app: s.app.name });
        }
        const focus = deps.sessions.adapter.focus;
        if (!focus) return fail(501, "this sessions adapter can't focus sessions");
        await focus(s.workspaceRef, deps.sessions.ctx, s.surfaceId);
        return json({ ok: true });
      }

      default:
        return fail(404, "not found");
    }
  } catch (e) {
    return fail(500, (e as Error).message);
  }
}
