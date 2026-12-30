import { readStates, type SessionState, stateAt } from "../session-state";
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
/** The id of the cmux window holding a workspace (by ref or id), from `cmux --json tree`. */
export function windowOf(tree: unknown, workspace: string): string | undefined {
  const windows = (tree as { windows?: { id?: string; workspaces?: { id?: string; ref?: string }[] }[] })?.windows ?? [];
  return windows.find((w) => w.workspaces?.some((ws) => ws.ref === workspace || ws.id === workspace))?.id;
}

/** The command that brings the cmux app to the front on macOS (no Apple events, so no permission prompt). */
export const activateCommand = (env: Record<string, string | undefined>) => ["open", "-b", env.CMUX_BUNDLE_ID || "com.cmuxterm.app"];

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
 * Drops hook states whose cmux tab is gone: an agent whose tab was closed never says it ended, and would
 * otherwise sit at the top of "waiting" for days. States with no tab (agents outside cmux) are kept, and
 * so is everything when the tabs couldn't be listed (`tabs` null).
 */
export function liveStates(states: SessionState[], tabs: Map<string, string> | null): SessionState[] {
  return tabs ? states.filter((s) => !s.surfaceId || tabs.has(s.surfaceId)) : states;
}

/** The agent's turn is over and nothing will carry it on: it finished, or paused on a limit with no reset time. */
const turnOver = (h: Pick<SessionState, "state" | "resetsAt">) => h.state === "finished" || (h.state === "paused" && !h.resetsAt);

/**
 * Hook-recorded sessions replace cmux's guess for any workspace they cover.
 * Workspaces with no hook state (sessions started before the hook) keep the cmux fallback.
 * A hook session is named after its own tab when known, since several can share a workspace.
 * A finished agent is waiting when cmux says its workspace needs input (Claude Code's "waiting for your
 * input" notice), so it waits exactly as long as cmux shows it, not for every turn that ever ended. A paused agent
 * isn't, until its limit has reset at `now` with nothing carrying it on: then it has finished. One paused with no reset
 * time has nothing to wait for, so it is waiting just as a finished one is.
 */
export function mergeSessions(cmux: Session[], hookStates: SessionState[], tabs: Map<string, string> = new Map(), now = Date.now()): Session[] {
  const titles = new Map(cmux.map((s) => [s.workspaceId, s.title]));
  const needsInput = new Set(cmux.filter((s) => s.waiting).map((s) => s.workspaceId));
  const hook = hookStates.map((h) => ({ ...h, state: stateAt(h, now) }));
  const fromHook: Session[] = hook.map((h) => ({
    workspaceRef: h.workspaceId ?? "",
    surfaceId: h.surfaceId,
    workspaceId: h.workspaceId,
    title: cleanTitle((h.surfaceId && tabs.get(h.surfaceId)) || (h.workspaceId && titles.get(h.workspaceId)) || h.branch || h.cwd),
    cwd: h.cwd,
    waiting: h.state === "asking" || h.state === "blocked" || (turnOver(h) && !!h.workspaceId && needsInput.has(h.workspaceId)),
    question: h.question ?? (h.state === "blocked" ? "needs permission" : undefined),
    source: "hook",
    state: h.state,
    ...(h.state === "paused" && h.resetsAt && { resetsAt: h.resetsAt }),
    updatedAt: h.updatedAt,
    hookSessionId: h.sessionId,
    project: h.project,
  }));
  const covered = new Set(hook.map((h) => h.workspaceId).filter(Boolean));
  return [...fromHook, ...cmux.filter((s) => !covered.has(s.workspaceId)).map((s) => ({ ...s, title: cleanTitle(s.title) }))];
}

/**
 * `cmux` adapter. Workspaces + waiting notifications, upgraded by the Claude Code
 * session-state hook where it has run. Options: agentRecentHours (default 24),
 * claudeHook (default true), agentProcesses (default ["claude"]: what `work serve` accepts
 * as an agent in the foreground before typing into a tab).
 */
export function cmuxAdapter(opts: AdapterOptions): SessionSource {
  const recentMs = (typeof opts.agentRecentHours === "number" ? opts.agentRecentHours : 24) * 3_600_000;
  const useHook = opts.claudeHook !== false;
  const agentNames = Array.isArray(opts.agentProcesses) ? (opts.agentProcesses as string[]) : ["claude"];

  /** Refuses unless an agent is in the foreground of that tab, checked right before typing. */
  async function assertAgent(surface: string | undefined, env: Record<string, string | undefined>) {
    if (!surface) throw new Error("only an agent's own tab can be typed into, and this session's tab isn't known");
    const tty = tabTtys(JSON.parse(await run(["cmux", "--json", "tree", "--id-format", "both"], { env }))).get(surface);
    if (!tty || !/^ttys?\d+$/.test(tty)) throw new Error("couldn't find that tab's terminal");
    const ps = await run(["ps", "-t", tty, "-o", "stat=,comm="], { env }).catch(() => "");
    if (!agentInForeground(ps, agentNames)) {
      throw new Error(`no agent (${agentNames.join(", ")}) is running in that tab any more, so the text would go to the shell. Nothing was sent.`);
    }
  }
  return {
    async collect(ctx) {
      const cmux = await collectSessions(ctx.now, recentMs, ctx.env);
      if (!useHook) return mergeSessions(cmux, []);
      let tabs: Map<string, string> | null = null;
      try {
        tabs = tabTitles(JSON.parse(await run(["cmux", "--json", "tree", "--id-format", "both"], { env: ctx.env })));
      } catch {
        // can't list tabs: keep every hook state, and fall back to workspace titles
      }
      return mergeSessions(cmux, liveStates(readStates(), tabs), tabs ?? new Map());
    },
    async focus(ref, ctx, surface) {
      await run(["cmux", "select-workspace", "--workspace", ref], { env: ctx.env });
      // Several agents can share a workspace: bring the right tab forward too.
      if (surface) await run(["cmux", "focus-panel", "--panel", surface, "--workspace", ref], { env: ctx.env });
      // Selecting only changes what cmux shows: bring the workspace's window, then cmux itself, to the front.
      try {
        const win = windowOf(JSON.parse(await run(["cmux", "--json", "tree", "--id-format", "both"], { env: ctx.env })), ref);
        if (win) await run(["cmux", "focus-window", "--window", win], { env: ctx.env });
      } catch {
        // can't tell which window: cmux keeps showing the one it has
      }
      if (process.platform === "darwin") await run(activateCommand(ctx.env)).catch(() => {});
    },
    async read(ref, ctx, surface, lines) {
      return run(["cmux", "read-screen", "--workspace", ref, ...(surface ? ["--surface", surface] : []), "--lines", String(lines)], { env: ctx.env });
    },
    async send(ref, ctx, surface, input) {
      await assertAgent(surface, ctx.env);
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

/** Every tab's tty by surface id, from `cmux --json tree --id-format both`. */
export function tabTtys(tree: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (typeof o.ref === "string" && o.ref.startsWith("surface:") && typeof o.id === "string" && typeof o.tty === "string") {
      out.set(o.id, o.tty);
    }
    Object.values(o).forEach(walk);
  };
  walk(tree);
  return out;
}

/**
 * Whether an agent owns the terminal right now: one of its processes is in the foreground
 * process group (`+` in ps STAT). When the agent has exited, the shell is in the foreground
 * instead, and typed text would run as a command.
 * `ps` is the output of `ps -t <tty> -o stat=,comm=`.
 */
export function agentInForeground(ps: string, agentNames: string[]): boolean {
  return ps.split("\n").some((line) => {
    const m = line.trim().match(/^(\S+)\s+(.+)$/);
    if (!m || !m[1]!.includes("+")) return false;
    const name = m[2]!.trim().split("/").pop()!;
    return agentNames.includes(name);
  });
}

/** `cmux new-workspace` prints "OK workspace:33". */
export function parseCreatedRef(output: string): SessionHandle["ref"] {
  return output.match(/\b(workspace:\d+)\b/)?.[1];
}
