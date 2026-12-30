import type { FeatureGraph, FeatureTicket, Hold, PrComment, PullRequest, Session, Ticket, Worktree } from "../types";
import { fillTemplate, sh } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost, SessionSource, TicketSource, WorktreeSource } from "./types";

type Shape = Record<string, "string" | "number" | "boolean">;

function check(port: string, item: unknown, index: number, required: Shape): Record<string, any> {
  if (typeof item !== "object" || item === null) throw new Error(`command (${port}): item ${index} is not an object`);
  for (const [field, type] of Object.entries(required)) {
    if (typeof (item as any)[field] !== type) {
      throw new Error(`command (${port}): item ${index} needs "${field}" (${type})`);
    }
  }
  return item as Record<string, any>;
}

function list(port: string, value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error(`command (${port}): expected a JSON array`);
  return value;
}

export function toWorktrees(value: unknown): Worktree[] {
  return list("worktrees", value).map((x, i) => {
    const w = check("worktrees", x, i, { repo: "string", path: "string", branch: "string" });
    return { repo: w.repo, path: w.path, branch: w.branch, lastCommitAt: w.lastCommitAt ?? null };
  });
}

export function toTickets(value: unknown): Ticket[] {
  return list("tickets", value).map((x, i) => {
    const t = check("tickets", x, i, { key: "string", title: "string" });
    return { key: t.key, title: t.title, status: t.status ?? "", statusCategory: t.statusCategory ?? "", url: t.url ?? "" };
  });
}

function toComments(port: string, index: number, value: unknown): PrComment[] {
  const ok = Array.isArray(value) && value.every((c) => typeof c?.author === "string" && c.author !== "" && typeof c.at === "string" && !Number.isNaN(Date.parse(c.at)) && (c.bot === undefined || typeof c.bot === "boolean"));
  if (!ok) throw new Error(`command (${port}): item ${index}'s comments must be a list of { author, at (ISO time), bot? (true or false) }`);
  return (value as PrComment[]).map((c) => ({ author: c.author, at: c.at, ...(c.bot === true && { bot: true }) }));
}

function toPrs(port: string, value: unknown): PullRequest[] {
  return list(port, value).map((x, i) => {
    const p = check(port, x, i, { repo: "string", number: "number", title: "string", url: "string", branch: "string" });
    return {
      repo: p.repo, number: p.number, title: p.title, url: p.url, branch: p.branch,
      ...(typeof p.base === "string" ? { base: p.base } : {}),
      draft: p.draft ?? false,
      reviewDecision: p.reviewDecision ?? null,
      ci: p.ci ?? null,
      updatedAt: p.updatedAt ?? "",
      author: p.author ?? "",
      reviews: p.reviews ?? [],
      lastCommitAt: p.lastCommitAt ?? null,
      requestedReviewers: p.requestedReviewers ?? [],
      ...(p.comments !== undefined && { comments: toComments(port, i, p.comments) }),
    };
  });
}

export function toCodeHost(value: unknown): { myPrs: PullRequest[]; reviewRequests: PullRequest[]; viewer?: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`command (codeHost): expected a JSON object { myPrs, reviewRequests }`);
  }
  const v = value as Record<string, unknown>;
  return {
    myPrs: toPrs("codeHost.myPrs", v.myPrs ?? []),
    reviewRequests: toPrs("codeHost.reviewRequests", v.reviewRequests ?? []),
    viewer: typeof v.viewer === "string" ? v.viewer : undefined,
  };
}

export function toSessions(value: unknown): Session[] {
  return list("sessions", value).map((x, i) => {
    const s = check("sessions", x, i, { cwd: "string" });
    return {
      workspaceRef: s.workspaceRef ?? "",
      title: s.title ?? s.cwd,
      cwd: s.cwd,
      waiting: s.waiting === true,
      workspaceId: s.workspaceId,
      question: s.question,
      source: "command",
    };
  });
}

/** A feature ticket's optional fields, and the type each must be when it's given. */
const FEATURE_EXTRAS: Shape = {
  status: "string", statusCategory: "string", url: "string",
  group: "string", outside: "boolean", size: "number", station: "string", owner: "string",
};

function toHolds(key: string, value: unknown): Hold[] {
  const ok = Array.isArray(value) && value.every((h) => typeof h?.reason === "string" && (h.url === undefined || typeof h.url === "string"));
  if (!ok) throw new Error(`command (features.tickets): ${key} holds must be a list of { reason, url }`);
  return (value as Hold[]).map((h) => ({ reason: h.reason, ...(h.url !== undefined && { url: h.url }) }));
}

function toFeatureTicket(x: unknown, i: number): FeatureTicket {
  const t = check("features.tickets", x, i, { key: "string", title: "string" });
  const extras: Partial<FeatureTicket> = {};
  for (const [field, type] of Object.entries(FEATURE_EXTRAS)) {
    if (t[field] === undefined) continue;
    if (typeof t[field] !== type) throw new Error(`command (features.tickets): ${t.key}'s "${field}" isn't a ${type}`);
    (extras as Record<string, unknown>)[field] = t[field];
  }
  return {
    key: t.key, title: t.title, status: "", statusCategory: "", url: "",
    ...extras,
    ...(t.holds !== undefined && { holds: toHolds(t.key, t.holds) }),
  };
}

/** A feature from a command: { tickets: [{ key, title, … }], links: [{ blocker, blocked }] }. */
export function toFeature(value: unknown): Omit<FeatureGraph, "name"> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`command (features): expected a JSON object { tickets, links }`);
  }
  const v = value as Record<string, unknown>;
  const tickets = list("features.tickets", v.tickets).map(toFeatureTicket);
  const links = list("features.links", v.links ?? []).map((x, i) => {
    const l = check("features.links", x, i, { blocker: "string", blocked: "string" });
    return { blocker: l.blocker, blocked: l.blocked };
  });
  return { tickets, links };
}

function runOption(opts: AdapterOptions): string {
  if (typeof opts.run !== "string" || !opts.run.trim()) throw new Error(`command adapter needs a "run" command line`);
  return opts.run;
}

async function runJson(line: string, ctx: AdapterContext): Promise<unknown> {
  const out = await sh(line, ctx.env);
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(`command printed non-JSON output: ${out.trim().slice(0, 80)}`);
  }
}

/**
 * `command` adapters: run any program that prints JSON in the port's shape.
 * Options: run (shell command line), envFile. As a feature, tickets prints { tickets, links } instead. Sessions also take focus/open templates:
 * focus: "tmux switch-client -t {ref}", open: "tmux new-window -P -c {path} -n {name} {command}".
 * Whatever `open` prints last is kept as the session's ref.
 */
export const commandWorktrees = (o: AdapterOptions): WorktreeSource => {
  const line = runOption(o);
  return { collect: async (ctx) => toWorktrees(await runJson(line, ctx)) };
};

export const commandCodeHost = (o: AdapterOptions): CodeHost => {
  const line = runOption(o);
  return { collect: async (ctx) => toCodeHost(await runJson(line, ctx)) };
};

export const commandTickets = (o: AdapterOptions): TicketSource => {
  const line = runOption(o);
  return {
    browseUrl: typeof o.browseUrl === "string" ? o.browseUrl : undefined,
    collect: async (ctx) => toTickets(await runJson(line, ctx)),
    features: async (ctx) => toFeature(await runJson(line, ctx)),
  };
};

export const commandSessions = (o: AdapterOptions): SessionSource => {
  const line = runOption(o);
  const source: SessionSource = { collect: async (ctx) => toSessions(await runJson(line, ctx)) };
  if (typeof o.focus === "string") {
    const t = o.focus;
    source.focus = async (ref, ctx, surface) => void (await sh(fillTemplate(t, { ref, surface: surface ?? "" }), ctx.env));
  }
  if (typeof o.open === "string") {
    const t = o.open;
    source.open = async (path, name, ctx, opts = {}) => {
      const ref = (await sh(fillTemplate(t, { path, name, command: opts.command ?? "", description: opts.description ?? "" }), ctx.env)).trim();
      return ref ? { ref: ref.split("\n").at(-1) } : undefined;
    };
  }
  return source;
};
