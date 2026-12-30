import type { AgentState } from "./session-state";

export const SCHEMA_VERSION = 4;

export type CiState = "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED" | null;
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;

export type Stage =
  | "ready"
  | "building"
  | "pr-draft"
  | "in-review"
  | "changes-requested"
  | "approved"
  | "unknown";

export interface Worktree {
  repo: string; // local repo name, e.g. "data"
  path: string;
  branch: string;
  lastCommitAt: number | null; // epoch ms
  /** Its latest commits, newest first, when the adapter says: they tie a branch with no ticket key to a PR. */
  commits?: string[];
}

export interface PullRequest {
  repo: string; // "owner/name"
  number: number;
  title: string;
  url: string;
  branch: string;
  /** The branch it merges into, when the code host says. A base that is another of your PRs' branches makes a stack. */
  base?: string;
  draft: boolean;
  reviewDecision: ReviewDecision;
  ci: CiState;
  updatedAt: string;
  author: string;
  /** Latest approve/request-changes review per reviewer. */
  reviews: { author: string; state: "APPROVED" | "CHANGES_REQUESTED" | string; submittedAt: string; bot?: boolean }[];
  lastCommitAt: string | null;
  /** Pending review requests (users or teams). */
  requestedReviewers: string[];
  /**
   * Who last said something on it and when, when the code host says: comment-only reviews (written in the review's
   * body or in its threads) and conversation comments, the author's own replies included. Only the latest few are
   * kept. Without it, an approval or change request is the only word a reviewer has.
   */
  comments?: PrComment[];
  /**
   * The code host's own word on whether it would merge now (GitHub's mergeStateStatus: CLEAN, BLOCKED, DIRTY,
   * BEHIND, UNSTABLE, HAS_HOOKS, UNKNOWN). It sees what the checks list can't, like a required check that never reported.
   */
  mergeState?: string;
  /** The repo's default branch, when the code host says. Only a PR into it is offered a merge button. */
  defaultBranch?: string;
  /** Review comment threads nobody has resolved yet, when the code host says. */
  openThreads?: number;
  /** Its head commit, when the code host says. */
  head?: string;
  /**
   * The PR it was stacked on has merged (its number here), but this one still merges into that PR's branch, which
   * nothing merges on from any more: GitHub retargets it only when that branch is deleted, which a merge through a
   * merge queue doesn't do. Retarget it to the default branch.
   */
  belowMerged?: number;
  /** Its base branch merges through a merge queue. Only known from a fresh look just before merging. */
  mergeQueue?: boolean;
  /** It's already in its branch's merge queue. */
  inMergeQueue?: boolean;
}

/** Someone's comment on a PR, at the time they wrote it (ISO). */
export interface PrComment {
  author: string;
  at: string;
  bot?: boolean;
}

export interface MyPrStatus {
  itemKey: string;
  pr: PullRequest;
  status: string;
  /** Who has to act next. */
  waitingOn: "me" | "reviewers";
  /** When the current wait started (ISO), for "waiting on reviewers". */
  since: string | null;
  /** Set when it's part of a stack of your PRs: the PR it's stacked on (none for the bottom one), its depth, and the stack's size. */
  stack?: { on?: number; depth: number; size: number };
  /** Approved, CI green (or none), no changes asked since the last push, not a draft, and not stacked on another of your PRs: merge it. */
  ready?: true;
}

export interface Ticket {
  key: string;
  title: string;
  status: string;
  statusCategory: "new" | "indeterminate" | "done" | string;
  url: string;
}

export interface Session {
  workspaceRef: string;
  title: string;
  cwd: string;
  waiting: boolean; // asking or blocked on the user
  workspaceId?: string;
  /** The tab inside the workspace, when known: several agents can share one workspace. */
  surfaceId?: string;
  /** From the session-state hook when present: what the agent is asking. */
  question?: string;
  /** Set when `work go --session` launched it: the item it belongs to. */
  itemKey?: string;
  /** Which adapter reported it, e.g. "hook", "cmux", "command". */
  source: string;
  /** From the session-state hook: what the agent is doing ("finished" = ended its turn, your prompt is next). */
  state?: AgentState;
  /** From the session-state hook, while paused: when the limit resets (ISO), when it could be told. */
  resetsAt?: string;
  /** From the session-state hook: when that state began (ISO). */
  updatedAt?: string;
  /** From the session-state hook: the agent's own session id, which tells apart agents outside cmux (no tab, no workspace). */
  hookSessionId?: string;
  /** From the session-state hook: Claude Code's folder for the agent's transcript, named after where it started. */
  project?: string;
  /** Set when the agent runs inside a desktop app (see src/adapters/apps.ts): a link that opens it there. */
  app?: { name: string; url: string; archived?: boolean };
}

export interface WorkItem {
  key: string; // ticket key, or branch name for ad-hoc work
  kind: "ticket" | "adhoc";
  title: string;
  ticket: Ticket | null;
  worktrees: Worktree[];
  prs: PullRequest[];
  sessions: Session[];
  stage: Stage;
}

/** "waiting" never appears in the list: it is a PR of mine reached directly, waiting on others. */
export type NeedKind = "review" | "changes" | "bot-changes" | "ci" | "agent" | "merge" | "review-approved" | "review-blocked" | "stale" | "waiting" | "retarget" | "conflicts";

export interface Need {
  kind: NeedKind;
  priority: number; // lower = more urgent
  itemKey: string;
  summary: string;
  detail: string;
  /** Clickable links for renderers. Optional: absent when unknown. */
  links: { ticket?: string; pr?: string };
  target: { type: "workspace"; ref: string; cwd?: string; surface?: string; url?: string } | { type: "url"; url: string } | { type: "worktree"; path: string; name: string };
}

export interface Snapshot {
  schemaVersion: typeof SCHEMA_VERSION;
  generatedAt: string;
  items: WorkItem[];
  reviewRequests: PullRequest[];
  needs: Need[];
  myPrs: MyPrStatus[];
  /** Every session seen, owned or not. */
  sessions: Session[];
  /** Every configured feature, in config order. One not read yet, or whose first read failed, is empty, and its warnings say why. */
  features: FeatureView[];
  errors: string[];
}

/** One ticket of a feature, as its source gives it. */
export interface FeatureTicket extends Ticket {
  /** What the view colours it by, e.g. its parent epic. */
  group?: string;
  /** A blocker the feature's own query didn't return: it can hold tickets up, but has no wave of its own. */
  outside?: boolean;
  /** How big it is, e.g. story points. Weights the heaviest path. */
  size?: number;
  /** The station the source says it's at, e.g. from a factory's run file. Wins over the one whosemove works out. */
  station?: string;
  /** Why a person, or something outside the feature, is holding it. Any hold makes it held. */
  holds?: Hold[];
  /** Whose move it is when it's at a human gate, e.g. its assignee. */
  owner?: string;
}

export interface Hold {
  reason: string;
  url?: string;
}

/**
 * What whosemove can see of a ticket's work, which puts it at a station: a worktree or agent and no PR yet; an open PR
 * that isn't green; a green PR waiting on a reviewer; an approved PR.
 */
export type StationSignal = "worktree" | "pr" | "review" | "approved";

/** One station a feature's tickets pass through on their way to done. */
export interface Station {
  name: string;
  /** Waits on a person, not on the factory. */
  gate?: boolean;
  /** What puts a ticket here when its source doesn't say. A station with none is only ever reached explicitly. */
  signals?: StationSignal[];
}

/** A feature as its source gives it: its tickets, and which ticket blocks which. */
export interface FeatureGraph {
  name: string;
  tickets: FeatureTicket[];
  links: { blocker: string; blocked: string }[];
}

/**
 * Where a ticket is on the line: finished, waiting on me, held by a person or something outside the feature, in
 * review, being built, free to start, or waiting on tickets in the feature.
 */
export type LineState = "done" | "needs-you" | "held" | "in-review" | "building" | "ready" | "blocked";

/**
 * Who holds a ticket's next step: me, a person (its owner or its PR's author), reviewers, an agent, the factory (it's
 * free to start), the tickets upstream of it, or something outside the feature.
 */
export type MoveWho = "you" | "person" | "reviewers" | "agent" | "factory" | "upstream" | "outside";

/** Whose move a ticket is, and why. */
export interface Move {
  who: MoveWho;
  /** The person's name, when `who` is "person" and whosemove knows it. */
  name?: string;
  why: string;
}

/** A ticket laid out on the line. Its `station` is where whosemove puts it, not the source's claim. */
export interface FeatureCard extends Omit<FeatureTicket, "station"> {
  /** 1 for a ticket nothing in the feature blocks; otherwise one more than its latest blocker's wave. */
  wave: number;
  state: LineState;
  blockedBy: string[];
  blocks: string[];
  /** Its blockers that aren't done yet, outside ones included. */
  waitingOn: string[];
  /** On the longest chain of tickets not done yet. */
  critical: boolean;
  /** The station it's at, if any: the source's own when the feature lists it, else the one whose signal matches its work. */
  station?: string;
  /** How many tickets, however far downstream, wait on it. */
  frees: number;
  /** Whose move it is; absent once it's done. */
  move?: Move;
  prs: PullRequest[];
  sessions: Session[];
  /** The agent sessions that worked on it, finished or not, newest first, apart from the live ones in `sessions`. */
  pastSessions: PastSessionRef[];
}

/**
 * A past agent session on a ticket, as the page gets it: never its folder, prompts or title. "built": it ran on the
 * ticket's branch, or the only PR it linked is the ticket's. "orchestrated": it only linked the ticket's PRs among
 * `otherPrs` others.
 */
export interface PastSessionRef {
  id: string;
  role: "built" | "orchestrated";
  startedAt: string;
  endedAt: string;
  /** How many PRs it linked that aren't this ticket's. */
  otherPrs: number;
}

export interface FeatureView {
  name: string;
  /** The feature's own tickets, by wave then key. */
  cards: FeatureCard[];
  /** Blockers outside the feature. */
  outside: FeatureTicket[];
  /** The longest chain of tickets not done yet, first to last. */
  criticalPath: string[];
  /** The chain of tickets not done yet with the largest total size, when tickets have sizes; otherwise empty. */
  heaviestPath: string[];
  /** The stations its tickets pass through, in order. */
  stations: Station[];
  counts: Record<LineState, number>;
  /** Things that make the waves wrong or a ticket stuck, e.g. a cycle in the links. */
  warnings: string[];
}

export interface RawInputs {
  worktrees: Worktree[];
  myPrs: PullRequest[];
  reviewRequests: PullRequest[];
  tickets: Ticket[];
  sessions: Session[];
  keyPattern: RegExp;
  now: number;
  staleAfterMs: number;
  /** Tracker browse URL prefix; ticket keys without a fetched ticket link to `${browseUrl}/${key}`. */
  browseUrl?: string;
  /** My login on the code host, to tell my own past reviews apart. */
  viewer?: string;
  /** Approvals a repo ("owner/name") needs before a review from me stops mattering. Default 1. */
  requiredApprovals?: (repo: string) => number;
}

/**
 * One named focus (config "focus"), e.g. work or side projects: the part of the snapshot it claims. Something shows in
 * a focus when one of its matchers claims it; a new kind of matcher is a field here, a key in the
 * config's object form (FOCUS_KEYS in src/config.ts), and a claim in CLAIMS (src/focus.ts).
 */
export interface Focus {
  name: string;
  /** "owner/*" or "owner/name" globs match code-host repos; bare names (globs too) match local repos (worktrees.repos keys). */
  repos: string[];
  /** Claims what is tied to no repo at all, like an agent working in a folder outside every repo. */
  noRepo: boolean;
  /** Claims a ticket with no PR or worktree yet, which no repo can tell apart. */
  tickets: boolean;
}
