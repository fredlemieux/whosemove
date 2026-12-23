import type { FeatureGraph, PullRequest, Session, Ticket, Worktree } from "../types";
import { fillTemplate, sh } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost, FeatureSource, SessionSource, TicketSource, WorktreeSource } from "./types";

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

/** A feature from a command: { tickets: [{ key, title, … }], links: [{ blocker, blocked }] }. */
export function toFeature(name: string, value: unknown): FeatureGraph {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`command (features): expected a JSON object { tickets, links }`);
  }
  const v = value as Record<string, unknown>;
  const tickets = list("features.tickets", v.tickets ?? []).map((x, i) => {
    const t = check("features.tickets", x, i, { key: "string", title: "string" });
    return {
      key: t.key, title: t.title, status: t.status ?? "", statusCategory: t.statusCategory ?? "", url: t.url ?? "",
      ...(typeof t.group === "string" ? { group: t.group } : {}),
      ...(t.outside === true ? { outside: true } : {}),
    };
  });
  const links = list("features.links", v.links ?? []).map((x, i) => {
    const l = check("features.links", x, i, { blocker: "string", blocked: "string" });
    return { blocker: l.blocker, blocked: l.blocked };
  });
  return { name, tickets, links };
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
 * Options: run (shell command line), envFile. Sessions also take focus/open templates:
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
  };
};

export const commandFeature = (o: AdapterOptions): FeatureSource => {
  const line = runOption(o);
  return { collect: async (ctx) => toFeature(String(o.name), await runJson(line, ctx)) };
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
