import { createHash, createHmac } from "node:crypto";
import { fillTemplate } from "../adapters/exec";
import type { PastSession } from "../adapters/types";
import type { Session, Snapshot } from "../types";

/**
 * Another local web app shown alongside the dashboard, such as a session replayer or a diff reviewer.
 * whosemove never changes it: a "tab" shows it under the dashboard's own header, a "button" opens it on its own,
 * and links take you from an agent or a PR straight to the right page in it.
 */
export interface ToolConfig {
  /** Its label. Default: its id in the config. */
  name?: string;
  /** Where it runs, e.g. http://127.0.0.1:4777. */
  url: string;
  /** "tab": shown inside the dashboard under its header. "button": opened in a browser tab of its own. Default "button". */
  show?: "tab" | "button";
  /**
   * Also usable from a phone or tablet: the server passes it through to them, on an origin of its own and behind a key.
   * Off by default: from another device, it then opens on this computer instead.
   */
  remote?: boolean;
  /**
   * A shell command that opens it on this computer in place of a browser tab, e.g. one that launches it as an
   * installed web app. {url} is filled with the page to open, quoted. For a "button" tool only.
   */
  open?: string;
  /**
   * Where in it to go, appended to `url`. `agent`: {sessionId} {project} (the folder in ~/.claude/projects that
   * holds the agent's transcript) {cwd}; a past session's page is built from it too, unless it needs {cwd}, which the
   * history doesn't keep. `worktree`: {path} {pathHash} (first 12 hex digits of the path's SHA-1) {branch}. `ticket`:
   * {feature} (the factory's name) {key}.
   */
  links?: { agent?: string; worktree?: string; ticket?: string };
}

export type ToolsConfig = Record<string, ToolConfig>;

/** What the page gets about a tool: never its key unless it can be passed through. */
export interface ToolInfo {
  id: string;
  name: string;
  show: "tab" | "button";
  remote: boolean;
  /** Opened by its own command on this computer, so the page asks the server rather than opening a tab. */
  ownOpen: boolean;
  up: boolean;
  links: { agent: boolean; worktree: boolean; ticket: boolean; session: boolean };
}

/** Checks and fills defaults; throws on a tool that can't work. */
export function parseTools(raw: unknown): ToolsConfig {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`"tools" must be an object of { id: { url, ... } }`);
  const out: ToolsConfig = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`tools: "${id}" must be lowercase letters, digits and dashes`);
    const t = v as Partial<ToolConfig> | null;
    if (!t || typeof t.url !== "string") throw new Error(`tools.${id} needs a "url"`);
    let url: URL;
    try {
      url = new URL(t.url);
    } catch {
      throw new Error(`tools.${id}.url isn't a URL: ${t.url}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`tools.${id}.url must be http or https`);
    if (t.show !== undefined && t.show !== "tab" && t.show !== "button") throw new Error(`tools.${id}.show must be "tab" or "button"`);
    if (t.remote !== undefined && typeof t.remote !== "boolean") throw new Error(`tools.${id}.remote must be true or false`);
    if (t.open !== undefined && (typeof t.open !== "string" || !t.open.includes("{url}"))) throw new Error(`tools.${id}.open must be a command with {url} in it`);
    if (t.open !== undefined && t.show === "tab") throw new Error(`tools.${id}.open only works with show "button": a tab is shown inside the dashboard`);
    for (const k of ["agent", "worktree", "ticket"] as const) {
      const l = t.links?.[k];
      if (l !== undefined && typeof l !== "string") throw new Error(`tools.${id}.links.${k} must be a string`);
    }
    out[id] = { ...t, url: url.origin + url.pathname.replace(/\/$/, ""), show: t.show ?? "button", remote: t.remote ?? false };
  }
  return out;
}

/** The command line that opens a page of a tool with its own `open` command, or nothing for a tool without one. */
export const openCommand = (tool: ToolConfig, url: string) => (tool.open ? fillTemplate(tool.open, { url }) : undefined);

/** Claude Code's folder name in ~/.claude/projects for a directory: every character but letters and digits becomes "-". */
export const projectDir = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? encodeURIComponent(values[k]!) : m));

/** The tool's page for an agent, or undefined when it has no agent link or the agent has no session id. */
export function agentLink(tool: ToolConfig, s: Pick<Session, "hookSessionId" | "cwd" | "project">): string | undefined {
  if (!tool.links?.agent || !s.hookSessionId) return undefined;
  return tool.url + fill(tool.links.agent, { sessionId: s.hookSessionId, project: s.project ?? projectDir(s.cwd), cwd: s.cwd });
}

/** A tool's agent link, when it can be filled for a past session: the history keeps no folder, so not one that needs {cwd}. */
const sessionTemplate = (tool: ToolConfig) => (tool.links?.agent?.includes("{cwd}") ? undefined : tool.links?.agent);

/** The tool's page for a past session, from its agent link, with the folder its transcript is really in as {project}. */
export function sessionLink(tool: ToolConfig, s: Pick<PastSession, "sessionId" | "project">): string | undefined {
  const template = sessionTemplate(tool);
  return template && tool.url + fill(template, { sessionId: s.sessionId, project: s.project });
}

/** The tool's page for a worktree, or undefined when it has no worktree link. */
export function worktreeLink(tool: ToolConfig, w: { path: string; branch: string }): string | undefined {
  if (!tool.links?.worktree) return undefined;
  const pathHash = createHash("sha1").update(w.path).digest("hex").slice(0, 12);
  return tool.url + fill(tool.links.worktree, { path: w.path, pathHash, branch: w.branch });
}

/** The tool's page for one ticket of a factory, or undefined when it has no ticket link. */
export function ticketLink(tool: ToolConfig, t: { feature: string; key: string }): string | undefined {
  if (!tool.links?.ticket) return undefined;
  return tool.url + fill(tool.links.ticket, { feature: t.feature, key: t.key });
}

/** A PR of yours' worktree: the one on its branch, else any of its item's. */
export function prWorktree(snap: Snapshot, repo: string, number: number) {
  const p = snap.myPrs.find((m) => m.pr.repo === repo && m.pr.number === number);
  if (!p) return undefined;
  const wts = snap.items.find((i) => i.key === p.itemKey)?.worktrees ?? [];
  return wts.find((w) => w.branch === p.pr.branch) ?? wts[0];
}

/** The secret in a passed-through tool's paths: tied to this server's token and the tool, so one tool's key opens no other. */
export const toolKey = (token: string, id: string) => createHmac("sha256", token).update(`tool:${id}`).digest("hex").slice(0, 32);

/** A tool's page as the dashboard should load it through the pass-through: /<id>/<key>/<the rest of its URL>. */
export function proxiedPath(tool: ToolConfig, id: string, token: string, url: string): string {
  return `/${id}/${toolKey(token, id)}/${url.slice(tool.url.length).replace(/^\//, "")}`;
}

/** Whether each tool answers at all (any HTTP response counts), asked at once with a short timeout. */
export async function checkTools(tools: ToolsConfig, fetcher: typeof fetch = fetch): Promise<Record<string, boolean>> {
  const entries = await Promise.all(
    Object.entries(tools).map(async ([id, t]) => {
      try {
        await fetcher(t.url + "/", { signal: AbortSignal.timeout(1_500), redirect: "manual" });
        return [id, true] as const;
      } catch {
        return [id, false] as const;
      }
    }),
  );
  return Object.fromEntries(entries);
}

export function toolInfo(tools: ToolsConfig, up: Record<string, boolean>): ToolInfo[] {
  return Object.entries(tools).map(([id, t]) => ({
    id,
    name: t.name ?? id,
    show: t.show ?? "button",
    remote: !!t.remote,
    ownOpen: !!t.open,
    up: !!up[id],
    links: { agent: !!t.links?.agent, worktree: !!t.links?.worktree, ticket: !!t.links?.ticket, session: !!sessionTemplate(t) },
  }));
}

/** Headers never passed on to a tool: the dashboard's own credentials, and hop-by-hop ones. */
const DROP = ["authorization", "cookie", "host", "connection", "keep-alive", "transfer-encoding", "upgrade", "origin", "referer"];

/**
 * The pass-through for tools with `remote: true`, served on its own origin so a tool's scripts can never reach the
 * dashboard's token. A request reaches a tool only under /<id>/<key>/, and only that tool's configured address.
 */
export async function proxyTool(req: Request, tools: ToolsConfig, token: string, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(req.url);
  const m = url.pathname.match(/^\/([a-z0-9][a-z0-9-]*)\/([0-9a-f]{32})(\/.*)?$/);
  const id = m?.[1];
  const tool = id ? tools[id] : undefined;
  if (!m || !id || !tool?.remote || !sameKey(m[2]!, toolKey(token, id))) return new Response("not found", { status: 404 });
  // Its page loads what it needs relative to itself, so it must be addressed as a folder.
  if (!m[3]) return new Response(null, { status: 308, headers: { location: `${url.pathname}/${url.search}` } });
  const headers = new Headers(req.headers);
  for (const h of DROP) headers.delete(h);
  try {
    const res = await fetcher(tool.url + m[3] + url.search, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
      redirect: "manual",
    });
    const out = new Headers(res.headers);
    out.delete("content-encoding"); // fetch has already decoded the body
    out.delete("content-length");
    return new Response(res.body, { status: res.status, headers: out });
  } catch (e) {
    return new Response(`${tool.name ?? id} isn't answering (${(e as Error).message})`, { status: 502 });
  }
}

function sameKey(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
