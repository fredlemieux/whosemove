import { isAppUrl } from "../adapters/apps";
import type { Need } from "../types";

/** What plain `work go` does for a need, decided before anything runs. */
export type Jump =
  | { action: "open-url"; url: string }
  | { action: "focus-session"; ref: string; surface?: string }
  | { action: "open-worktree"; path: string; name: string }
  | { action: "cd"; dir: string }
  | { action: "none"; reason: string };

export function jumpFor(need: Need, can: { focus: boolean; open: boolean }): Jump {
  const t = need.target;
  if (t.type === "url") return { action: "open-url", url: t.url };
  if (t.type === "workspace" && t.ref && can.focus) return { action: "focus-session", ref: t.ref, ...(t.surface ? { surface: t.surface } : {}) };
  // An agent inside a desktop app (e.g. Conductor) opens there, but only by a link that app builds.
  if (t.type === "workspace" && t.url && isAppUrl(t.url)) return { action: "open-url", url: t.url };
  if (t.type === "worktree" && can.open) return { action: "open-worktree", path: t.path, name: t.name };
  const dir = t.type === "worktree" ? t.path : t.cwd;
  return dir ? { action: "cd", dir } : { action: "none", reason: "this sessions adapter can't jump to a session" };
}

/** One line saying what a jump does (or would do, with --dry-run). */
export function describeJump(j: Jump): string {
  switch (j.action) {
    case "open-url": return `  opens ${j.url}`;
    case "focus-session": return `  focuses session ${j.ref}${j.surface ? ` (tab ${j.surface})` : ""}`;
    case "open-worktree": return `  opens a session named ${j.name} in ${j.path}`;
    case "cd": return `  cd ${j.dir}`;
    case "none": return `  (${j.reason})`;
  }
}
