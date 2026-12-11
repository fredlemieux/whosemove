import { expandHome } from "../paths";
import type { Worktree } from "../types";
import { run } from "./exec";
import type { AdapterOptions, WorktreeSource } from "./types";

export function parsePorcelain(repo: string, text: string): Omit<Worktree, "lastCommitAt">[] {
  const out: Omit<Worktree, "lastCommitAt">[] = [];
  for (const block of text.trim().split("\n\n")) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    if (path && branch) out.push({ repo, path, branch });
  }
  return out;
}

/** How many of a worktree's latest commits it reports: enough to stay tied to its PR while it is ahead of it. */
const RECENT = 20;

async function recent(path: string): Promise<Pick<Worktree, "lastCommitAt" | "commits">> {
  try {
    const lines = (await run(["git", "-C", path, "log", `-${RECENT}`, "--format=%H %ct"])).trim().split("\n").filter(Boolean);
    const at = lines[0]?.split(" ")[1];
    return { lastCommitAt: at ? Number(at) * 1000 : null, commits: lines.map((l) => l.split(" ")[0]!) };
  } catch {
    return { lastCommitAt: null };
  }
}

export async function collectWorktrees(repos: Record<string, string>): Promise<Worktree[]> {
  const perRepo = await Promise.all(
    Object.entries(repos).map(async ([name, path]) =>
      parsePorcelain(name, await run(["git", "-C", path, "worktree", "list", "--porcelain"])),
    ),
  );
  const flat = perRepo.flat().filter((w) => w.branch !== "main" && w.branch !== "master");
  return Promise.all(flat.map(async (w) => ({ ...w, ...(await recent(w.path)) })));
}

/** `git` adapter. Options: repos: { shortName: "~/path/to/repo" }. */
export function gitAdapter(opts: AdapterOptions): WorktreeSource {
  const repos = (opts.repos ?? {}) as Record<string, string>;
  const expanded = Object.fromEntries(Object.entries(repos).map(([k, v]) => [k, expandHome(v)]));
  return { collect: () => collectWorktrees(expanded) };
}
