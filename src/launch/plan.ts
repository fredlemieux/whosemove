import { homedir } from "node:os";
import { join } from "node:path";
import { fillTemplate } from "../adapters/exec";
import type { Config } from "../config";
import { expandHome } from "../paths";
import type { Need, NeedKind, PullRequest, Session, Snapshot } from "../types";
import { type Launch, liveLaunch } from "./ledger";

/** Needs about someone else's PR: their code, their Claude config. */
export const OTHERS_KINDS: NeedKind[] = ["review", "review-approved", "review-blocked"];

export const DEFAULT_WORKTREE_PATH = "~/dev/worktrees/{repoName}/{branch}";
export const PROMPTS_DIR = process.env.WORK_PROMPTS_DIR ?? join(homedir(), ".cache/work/prompts");

export type Vars = Record<string, string>;

export type Checkout =
  | {
      type: "worktree";
      repoDir: string;
      path: string;
      /** git args, run with `git -C repoDir`. */
      fetch: string[];
      /** git args for a fresh worktree. */
      add: string[];
      /** git args when the branch already exists locally (never reset it). */
      addExisting?: string[];
      /** Someone else's PR, checked out detached: a folder left from an earlier review is moved to the PR's latest commit. */
      detached?: boolean;
    }
  | { type: "command"; line: string };

export type Plan =
  | { action: "focus"; ref: string; surface?: string; why: string }
  /** The item's agent runs inside a desktop app (e.g. Conductor): open it there instead of starting another. */
  | { action: "open-app"; app: string; url: string; why: string }
  | {
      action: "launch";
      itemKey: string;
      kind: NeedKind;
      name: string;
      description: string;
      playbook: string;
      vars: Vars;
      /** null until a checkout command reports it. */
      workDir: string | null;
      /** null = start in workDir. */
      launchDir: string | null;
      checkout: Checkout | null;
      /** Whether workDir holds the PR's code (a checkout or the item's own worktree). */
      onPrCode: boolean;
      /** Whether workDir is a configured clone of the PR's repo. False = just where work ran. */
      repoKnown: boolean;
      /** Check the checked-out PR for Claude config changes before starting the agent in it. */
      checkConfig: boolean;
      agentCommand: string;
    };

export interface PlanInput {
  need: Need;
  snapshot: Pick<Snapshot, "items" | "reviewRequests" | "sessions">;
  cfg: Pick<Config, "agent" | "checkout" | "playbooks" | "worktrees">;
  ledger: Launch[];
  cwd: string;
  /** Start a fresh session even if one is already running for this item. */
  forceNew?: boolean;
}

/** Fills {name} placeholders with plain text (for prompts). Unknown ones are left visible. */
export function fillText(template: string, vars: Vars): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k]! : m));
}

const safeSegment = (s: string) => s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "");

export function findPr(need: Need, snapshot: PlanInput["snapshot"]): PullRequest | undefined {
  if (!need.links.pr) return undefined;
  const all = [...snapshot.reviewRequests, ...snapshot.items.flatMap((i) => i.prs)];
  return all.find((p) => p.url === need.links.pr);
}

/** The local clone for "owner/name": explicit checkout.repos first, then worktrees.repos by name. */
export function repoDirFor(repo: string, cfg: PlanInput["cfg"]): string | undefined {
  const explicit = cfg.checkout.repos?.[repo];
  if (explicit) return expandHome(explicit);
  const name = repo.split("/").at(-1)!;
  const local = (cfg.worktrees.repos ?? {}) as Record<string, string>;
  return local[name] ? expandHome(local[name]) : undefined;
}

function varsFor(need: Need, pr: PullRequest | undefined): Vars {
  const v: Vars = { key: need.itemKey, title: pr?.title ?? need.summary };
  if (pr) {
    Object.assign(v, {
      url: pr.url, repo: pr.repo, repoName: pr.repo.split("/").at(-1)!,
      number: String(pr.number), branch: pr.branch, author: pr.author,
    });
  }
  return v;
}

function worktreeCheckout(pr: PullRequest, kind: NeedKind, repoDir: string, pathTemplate: string): Checkout {
  const filled = expandHome(fillText(pathTemplate, {
    repoName: safeSegment(pr.repo.split("/").at(-1)!), branch: safeSegment(pr.branch), number: String(pr.number),
  }));
  if (OTHERS_KINDS.includes(kind)) {
    // Branch names repeat across forks (two PRs from "main"): a review folder is the PR's own, by number.
    const path = pathTemplate.includes("{number}") ? filled : `${filled}-pr${pr.number}`;
    // Their PR head, detached: works for forks and leaves no local branch behind.
    return { type: "worktree", repoDir, path, detached: true, fetch: ["fetch", "origin", `pull/${pr.number}/head`], add: ["worktree", "add", "--detach", path, "FETCH_HEAD"] };
  }
  const path = filled;
  return {
    type: "worktree", repoDir, path,
    fetch: ["fetch", "origin", pr.branch],
    add: ["worktree", "add", "--track", "-b", pr.branch, path, `origin/${pr.branch}`],
    addExisting: ["worktree", "add", path, pr.branch],
  };
}

type Existing = { session: Session; plan: Plan };

/**
 * The agents already on an item, wherever they run: one work launched for this kind of need, one in the item's
 * worktree, or one inside a desktop app (e.g. Conductor) whose workspace isn't archived.
 */
function existingAgents(need: Need, itemSessions: Session[], sessions: Session[], ledger: Launch[]): Existing[] {
  const out: Existing[] = [];
  const live = liveLaunch(ledger, sessions, need.itemKey, need.kind);
  if (live) out.push({ session: live.session, plan: { action: "focus", ref: live.session.workspaceRef || live.launch.ref || live.launch.id!, surface: live.session.surfaceId, why: `already launched ${live.launch.launchedAt.slice(0, 16).replace("T", " ")}` } });
  for (const s of itemSessions) {
    if (s.workspaceRef) out.push({ session: s, plan: { action: "focus", ref: s.workspaceRef, surface: s.surfaceId, why: "an agent is already working in this item's worktree" } });
    else if (s.app && !s.app.archived) out.push({ session: s, plan: { action: "open-app", app: s.app.name, url: s.app.url, why: `an agent is already working on this in ${s.app.name}` } });
  }
  return out;
}

/**
 * How much an agent needs looking at: waiting on you, then working, then idle. Its time only says when its state
 * last changed, so a long task looks old: the state has to come first.
 */
export const agentRank = (s: Session) => (s.waiting ? 2 : s.state === "working" ? 1 : 0);

/** Where the work is happening now: the highest-ranked agent, then the one whose state changed last (ties keep order). */
export function mostActive<T extends { session: Session }>(agents: T[]): T | undefined {
  const at = (s: Session) => (s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0);
  return [...agents].sort((a, b) => agentRank(b.session) - agentRank(a.session) || at(b.session) - at(a.session))[0];
}

/** Decides what `work go <n> --session` does. Pure: no I/O. */
export function plan({ need, snapshot, cfg, ledger, cwd, forceNew = false }: PlanInput): Plan {
  if (need.kind === "agent") {
    if (need.target.type === "workspace" && need.target.ref) return { action: "focus", ref: need.target.ref, surface: need.target.surface, why: "the agent is already waiting on you" };
    throw new Error("This agent's session can't be focused by the current sessions adapter.");
  }

  const item = snapshot.items.find((i) => i.key === need.itemKey);
  const already = forceNew ? undefined : mostActive(existingAgents(need, item?.sessions ?? [], snapshot.sessions, ledger));
  if (already) return already.plan;

  const playbook = cfg.playbooks[need.kind];
  if (!playbook) throw new Error(`No playbook for "${need.kind}". Add playbooks.${need.kind} to your config to launch a session for it.`);

  const pr = findPr(need, snapshot);
  const vars = varsFor(need, pr);
  const others = OTHERS_KINDS.includes(need.kind);
  // The worktree on the PR's own branch. Another worktree of the same ticket holds different code.
  const existing = (pr ? item?.worktrees.find((w) => w.branch === pr.branch) : item?.worktrees[0])?.path;
  const repoDir = pr ? repoDirFor(pr.repo, cfg) : undefined;
  const strategy = cfg.checkout.strategy;

  let workDir: string | null;
  let checkout: Checkout | null = null;
  /** workDir is a known clone of the PR's repo (or holds its code). */
  let repoKnown = true;
  if (existing) {
    workDir = existing;
  } else if (strategy === "none" || !pr) {
    workDir = repoDir ?? cwd;
    repoKnown = !!repoDir;
  } else if (strategy === "worktree") {
    if (!repoDir) throw new Error(`Don't know where ${pr.repo} is cloned. Add it to worktrees.repos or checkout.repos.`);
    const wt = worktreeCheckout(pr, need.kind, repoDir, cfg.checkout.path ?? DEFAULT_WORKTREE_PATH);
    checkout = wt;
    workDir = wt.type === "worktree" ? wt.path : null;
  } else {
    checkout = {
      type: "command",
      line: fillTemplate(cfg.checkout.run!, { repo: pr.repo, number: String(pr.number), branch: pr.branch, url: pr.url, kind: need.kind }),
    };
    workDir = null;
  }

  const launchDir = cfg.agent.launchDir ? expandHome(cfg.agent.launchDir) : null;
  const onPrCode = !!existing || strategy !== "none";
  const label = { review: "Review", "review-approved": "Re-check", "review-blocked": "Review", changes: "Fix review on", "bot-changes": "Fix bot review on", ci: "Fix CI on", merge: "Merge", stale: "Resume", agent: "", waiting: "Follow up on", retarget: "Retarget", conflicts: "Resolve conflicts on" }[need.kind];
  return {
    action: "launch",
    itemKey: need.itemKey,
    kind: need.kind,
    name: `${need.itemKey} ${need.kind}`,
    description: pr ? `${label} ${vars.repoName} #${pr.number}` : `${label} ${need.itemKey}`,
    playbook,
    vars,
    workDir,
    launchDir,
    checkout,
    onPrCode: onPrCode && !!pr,
    repoKnown,
    checkConfig: others && onPrCode && !launchDir,
    agentCommand: cfg.agent.command,
  };
}

/** An honest sentence about where the PR's code is, for the {where} placeholder. */
export function whereSentence(p: Pick<Extract<Plan, { action: "launch" }>, "kind" | "onPrCode" | "repoKnown" | "vars">, workDir: string): string {
  const v = p.vars;
  if (!v.url) return `Work in ${workDir}.`;
  if (p.onPrCode) {
    return OTHERS_KINDS.includes(p.kind)
      ? `The PR's code is checked out at ${workDir}.`
      : `Branch ${v.branch} is checked out at ${workDir}.`;
  }
  if (!p.repoKnown) {
    return OTHERS_KINDS.includes(p.kind)
      ? `The PR is not checked out locally. Read the change with \`gh pr diff ${v.number} -R ${v.repo}\` and \`gh pr view ${v.number} -R ${v.repo}\`.`
      : `Branch ${v.branch} of ${v.repo} is not known to be checked out anywhere here. Find or make a checkout of it before changing anything; if unsure, stop and ask me.`;
  }
  return OTHERS_KINDS.includes(p.kind)
    ? `The repository is at ${workDir}, but the PR's branch is NOT checked out there and may differ from it. ` +
        `Read the change with \`gh pr diff ${v.number} -R ${v.repo}\` and \`gh pr view ${v.number} -R ${v.repo}\`; do not switch branches.`
    : `The repository is at ${workDir}. Check that branch ${v.branch} is checked out before changing anything; if it is not, stop and ask me.`;
}

/** The prompt and the agent's shell command, once the work directory is known. */
export function render(p: Extract<Plan, { action: "launch" }>, workDir: string) {
  const prompt = fillText(p.playbook, { ...p.vars, worktree: workDir, where: whereSentence(p, workDir) });
  const launchDir = p.launchDir ?? workDir;
  const promptFile = join(PROMPTS_DIR, `${safeSegment(p.itemKey)}-${p.kind}.md`);
  const command = fillTemplate(p.agentCommand, { prompt, promptFile, worktree: workDir, launchDir });
  return { prompt, launchDir, promptFile, usesPromptFile: p.agentCommand.includes("{promptFile}"), command };
}

/** Changed paths that change how Claude Code behaves when started inside the checkout. */
export function claudeConfigFiles(paths: string[]): string[] {
  return paths.filter((f) => /^\.claude\//.test(f) || /(^|\/)CLAUDE(\.local)?\.md$/.test(f) || /^\.mcp\.json$/.test(f));
}
