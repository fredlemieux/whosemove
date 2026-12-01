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

async function lastCommit(path: string): Promise<number | null> {
  try {
    const s = (await run(["git", "-C", path, "log", "-1", "--format=%ct"])).trim();
    return s ? Number(s) * 1000 : null;
  } catch {
    return null;
  }
}

export async function collectWorktrees(repos: Record<string, string>): Promise<Worktree[]> {
  const perRepo = await Promise.all(
    Object.entries(repos).map(async ([name, path]) =>
      parsePorcelain(name, await run(["git", "-C", path, "worktree", "list", "--porcelain"])),
    ),
  );
  const flat = perRepo.flat().filter((w) => w.branch !== "main" && w.branch !== "master");
  return Promise.all(flat.map(async (w) => ({ ...w, lastCommitAt: await lastCommit(w.path) })));
}

/** `git` adapter. Options: repos: { shortName: "~/path/to/repo" }. */
export function gitAdapter(opts: AdapterOptions): WorktreeSource {
  const repos = (opts.repos ?? {}) as Record<string, string>;
  const expanded = Object.fromEntries(Object.entries(repos).map(([k, v]) => [k, expandHome(v)]));
  return { collect: () => collectWorktrees(expanded) };
}
