export const SCHEMA_VERSION = 3;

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
  state?: "working" | "asking" | "blocked" | "finished";
  /** From the session-state hook: when that state began (ISO). */
  updatedAt?: string;
  /** From the session-state hook: the agent's own session id, which tells apart agents outside cmux (no tab, no workspace). */
  hookSessionId?: string;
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
  /** One per configured feature: its tickets laid out in waves. Absent from snapshots older than features. */
  features?: FeatureView[];
  errors: string[];
}

/** One ticket of a feature, as its source gives it. */
export interface FeatureTicket {
  key: string;
  title: string;
  status: string;
  statusCategory: "new" | "indeterminate" | "done" | string;
  url: string;
  /** What the view colours it by, e.g. its parent epic. */
  group?: string;
  /** A blocker the feature's own query didn't return: it can hold tickets up, but has no wave of its own. */
  outside?: boolean;
}

/** A feature as its source gives it: its tickets, and which ticket blocks which. */
export interface FeatureGraph {
  name: string;
  tickets: FeatureTicket[];
  links: { blocker: string; blocked: string }[];
}

/** Where a ticket is on the line: finished, waiting on me, in review, being built, free to start, or held up. */
export type LineState = "done" | "needs-you" | "in-review" | "building" | "ready" | "blocked";

export interface FeatureCard extends FeatureTicket {
  /** 1 for a ticket nothing in the feature blocks; otherwise one more than its latest blocker's wave. */
  wave: number;
  state: LineState;
  blockedBy: string[];
  blocks: string[];
  /** Its blockers that aren't done yet, outside ones included. */
  waitingOn: string[];
  /** On the longest chain of tickets not done yet. */
  critical: boolean;
  prs: PullRequest[];
  sessions: Session[];
}

export interface FeatureView {
  name: string;
  /** The feature's own tickets, by wave then key. */
  cards: FeatureCard[];
  /** Blockers outside the feature. */
  outside: FeatureTicket[];
  /** The longest chain of tickets not done yet, first to last. */
  criticalPath: string[];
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
