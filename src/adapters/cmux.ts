import { readStates, type SessionState } from "../session-state";
import type { Session } from "../types";
import { run } from "./exec";
import type { AdapterOptions, SessionHandle, SessionSource } from "./types";

export interface CmuxNotification {
  workspace_id: string;
  created_at: string;
  is_read: boolean;
  subtitle: string;
  body: string;
}

/**
 * Workspaces whose LATEST notification says the agent is waiting, and which are either
 * unread or recent. Read state alone is not enough: switching to a tab marks it read
 * without answering. The recency window keeps long-idle sessions out of the queue.
 */
export function waitingWorkspaces(notes: CmuxNotification[], now: number, recentMs: number): Set<string> {
  const latest = new Map<string, CmuxNotification>();
  for (const n of notes) {
    const prev = latest.get(n.workspace_id);
    if (!prev || n.created_at > prev.created_at) latest.set(n.workspace_id, n);
  }
  const ids = [...latest.values()]
    .filter((n) => /waiting/i.test(`${n.subtitle} ${n.body}`))
    .filter((n) => !n.is_read || now - Date.parse(n.created_at) < recentMs)
    .map((n) => n.workspace_id);
  return new Set(ids);
}

/** cmux workspaces + which ones have an agent waiting. Returns [] when cmux isn't available. */
export async function collectSessions(now: number, recentMs: number, env?: Record<string, string | undefined>): Promise<Session[]> {
  let ws: any[];
  let notes: any[];
  try {
    const [w, n] = await Promise.all([
      run(["cmux", "--json", "workspace", "list"], { env }),
      run(["cmux", "list-notifications", "--json"], { env }),
    ]);
    ws = JSON.parse(w).workspaces ?? [];
    notes = JSON.parse(n) ?? [];
  } catch {
    return [];
  }
  const waiting = waitingWorkspaces(notes, now, recentMs);
  return ws
    .filter((w) => w.current_directory)
    .map((w) => ({
      workspaceRef: w.ref,
      title: w.custom_title ?? w.title ?? "",
      cwd: w.current_directory,
      waiting: waiting.has(w.id),
      workspaceId: w.id,
      source: "cmux" as const,
    }));
}

/** Strips the status glyph agents put in front of tab titles ("✳ Fix CI" → "Fix CI"). */
export function cleanTitle(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, "").trim() || title.trim();
}

/** Every tab's title by surface id, from `cmux --json tree --id-format both`. */
export function tabTitles(tree: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (typeof o.ref === "string" && o.ref.startsWith("surface:") && typeof o.id === "string" && typeof o.title === "string") {
      out.set(o.id, o.title);
    }
    Object.values(o).forEach(walk);
  };
  walk(tree);
  return out;
}

/**
 * Hook-recorded sessions replace cmux's guess for any workspace they cover.
 * Workspaces with no hook state (sessions started before the hook) keep the cmux fallback.
 * A hook session is named after its own tab when known, since several can share a workspace.
 */
export function mergeSessions(cmux: Session[], hook: SessionState[], tabs: Map<string, string> = new Map()): Session[] {
  const titles = new Map(cmux.map((s) => [s.workspaceId, s.title]));
  const fromHook: Session[] = hook.map((h) => ({
    workspaceRef: h.workspaceId ?? "",
    surfaceId: h.surfaceId,
    workspaceId: h.workspaceId,
    title: cleanTitle((h.surfaceId && tabs.get(h.surfaceId)) || (h.workspaceId && titles.get(h.workspaceId)) || h.branch || h.cwd),
    cwd: h.cwd,
    waiting: h.state === "asking" || h.state === "blocked",
    question: h.question ?? (h.state === "blocked" ? "needs permission" : undefined),
    source: "hook",
  }));
  const covered = new Set(hook.map((h) => h.workspaceId).filter(Boolean));
  return [...fromHook, ...cmux.filter((s) => !covered.has(s.workspaceId)).map((s) => ({ ...s, title: cleanTitle(s.title) }))];
}

/**
 * `cmux` adapter. Workspaces + waiting notifications, upgraded by the Claude Code
 * session-state hook where it has run. Options: agentRecentHours (default 24),
 * claudeHook (default true).
 */
export function cmuxAdapter(opts: AdapterOptions): SessionSource {
  const recentMs = (typeof opts.agentRecentHours === "number" ? opts.agentRecentHours : 24) * 3_600_000;
  const useHook = opts.claudeHook !== false;
  return {
    async collect(ctx) {
      const cmux = await collectSessions(ctx.now, recentMs, ctx.env);
      if (!useHook) return mergeSessions(cmux, []);
      let tabs = new Map<string, string>();
      try {
        tabs = tabTitles(JSON.parse(await run(["cmux", "--json", "tree", "--id-format", "both"], { env: ctx.env })));
      } catch {
        // titles are a nicety: fall back to workspace titles
      }
      return mergeSessions(cmux, readStates(), tabs);
    },
    async focus(ref, ctx, surface) {
      await run(["cmux", "select-workspace", "--workspace", ref], { env: ctx.env });
      // Several agents can share a workspace: bring the right tab forward too.
      if (surface) await run(["cmux", "focus-panel", "--panel", surface, "--workspace", ref], { env: ctx.env });
    },
    async read(ref, ctx, surface, lines) {
      return run(["cmux", "read-screen", "--workspace", ref, ...(surface ? ["--surface", surface] : []), "--lines", String(lines)], { env: ctx.env });
    },
    async send(ref, ctx, surface, input) {
      const target = ["--workspace", ref, ...(surface ? ["--surface", surface] : [])];
      if ("text" in input) await run(["cmux", "send", ...target, "--", input.text], { env: ctx.env });
      else await run(["cmux", "send-key", ...target, "--", input.key], { env: ctx.env });
    },
    async open(path, name, ctx, opts = {}) {
      const args = ["cmux", "new-workspace", "--cwd", path, "--name", name, "--focus", "true"];
      if (opts.description) args.push("--description", opts.description);
      if (opts.command) args.push("--command", opts.command);
      const ref = parseCreatedRef(await run(args, { env: ctx.env }));
      if (!ref) return;
      try {
        const list = JSON.parse(await run(["cmux", "--json", "workspace", "list"], { env: ctx.env }));
        return { ref, id: (list.workspaces ?? []).find((w: any) => w.ref === ref)?.id };
      } catch {
        return { ref };
      }
    },
  };
}

/** `cmux new-workspace` prints "OK workspace:33". */
export function parseCreatedRef(output: string): SessionHandle["ref"] {
  return output.match(/\b(workspace:\d+)\b/)?.[1];
}
