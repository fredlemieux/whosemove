import type { CiState, FeatureGraph, PullRequest, Session, Ticket, Worktree } from "../types";

/**
 * Options for one port, straight from config.json. `adapter` picks the implementation;
 * every other key is that adapter's own option. Two options work on every adapter:
 * `envFile` (a path or list of .env files) and, where an adapter reads secrets, `env`
 * (maps the adapter's variable names to yours).
 */
export type AdapterOptions = { adapter: string } & Record<string, unknown>;

export interface AdapterContext {
  now: number;
  /** process.env merged with this adapter's envFile(s). Shell variables win. */
  env: Record<string, string | undefined>;
}

export interface WorktreeSource {
  collect(ctx: AdapterContext): Promise<Worktree[]>;
}

export type MergeOutcome = "merged" | "queued" | "pending";

export interface CodeHost {
  /** viewer = my login, when the host can say; it sharpens whose-move for reviews. */
  collect(ctx: AdapterContext): Promise<{ myPrs: PullRequest[]; reviewRequests: PullRequest[]; viewer?: string }>;
  /** A PR as it is right now, its head commit, and the CI state of its base branch. Needed, with merge, for the merge button. */
  latest?(pr: PullRequest, ctx: AdapterContext): Promise<{ pr: PullRequest; head: string; baseCi: CiState }>;
  /**
   * Squash-merges a PR, only if its head is still `head`, and says how it went: merged, joined a merge queue, or
   * still going when it stopped waiting. Throws with the host's reason when it fails. Optional: without it the
   * dashboard offers no merge button.
   */
  merge?(pr: PullRequest, ctx: AdapterContext, head: string): Promise<MergeOutcome>;
  /**
   * Reruns the failed CI jobs on commit `head` of a PR and says how many runs it restarted. Throws when there's
   * nothing it can rerun. Optional: without it the dashboard offers no rerun button.
   */
  rerunFailed?(pr: PullRequest, ctx: AdapterContext, head: string): Promise<number>;
  /** Points a PR at another base branch. Optional: without it the dashboard offers no retarget button. */
  retarget?(pr: PullRequest, ctx: AdapterContext, base: string): Promise<void>;
}

export interface TicketSource {
  collect(ctx: AdapterContext): Promise<Ticket[]>;
  /** Prefix for ticket links when a key has no fetched ticket, e.g. https://acme.atlassian.net/browse */
  browseUrl?: string;
  /**
   * Reads a feature (config `features`): the tickets its options pick out and which blocks which. Built from the
   * feature's own options, not the tickets port's; collection names the graph. Optional: without it the adapter
   * can't feed a feature.
   */
  features?(ctx: AdapterContext): Promise<Omit<FeatureGraph, "name">>;
}

export interface SessionSource {
  collect(ctx: AdapterContext): Promise<Session[]>;
  /** Bring an existing session to the front (`work go` on an agent item). */
  focus?(ref: string, ctx: AdapterContext, surface?: string): Promise<void>;
  /**
   * Start a session in a directory (`work go` on a stale item, `work go --session`).
   * `command` runs in it once it exists. Returns the new session's handle when known,
   * so `work` can find it again.
   */
  open?(path: string, name: string, ctx: AdapterContext, opts?: OpenOptions): Promise<SessionHandle | void>;
  /** The last `lines` lines of a session's terminal, as plain text (`work serve`'s agent inbox). */
  read?(ref: string, ctx: AdapterContext, surface: string | undefined, lines: number): Promise<string>;
  /** Types text into a session, or presses one key (e.g. "enter", "escape"), without focusing it. */
  send?(ref: string, ctx: AdapterContext, surface: string | undefined, input: { text: string } | { key: string }): Promise<void>;
}

export interface OpenOptions {
  command?: string;
  description?: string;
}

/** How a sessions adapter identifies a session it opened. Either may be absent. */
export interface SessionHandle {
  ref?: string;
  id?: string;
}

/** A PR a past session opened or pushed to, and the branch the session was on when it did, when known. */
export interface PastPr {
  repo: string;
  number: number;
  branch?: string;
}

/**
 * One agent session from the past (or still going), as a history adapter finds it. Nothing a person wrote or read in
 * it: only what ties it to a ticket and where a session viewer finds it.
 */
export interface PastSession {
  sessionId: string;
  /** Which adapter found it, e.g. "claude-transcripts". */
  source: string;
  /** Where a session viewer finds it: for Claude Code, its folder name under projects/. Never sent to the page. */
  project: string;
  /** Every branch it ran on, first seen first. */
  branches: string[];
  /** The PRs it opened or pushed to, first first. */
  prs: PastPr[];
  /** ISO. */
  startedAt: string;
  /** ISO: when it last wrote anything. */
  endedAt: string;
}

/**
 * The agent sessions that have run, finished or not, so a ticket can list the ones that worked on it. Read in the
 * background with the factories; an adapter should keep its own cache, since it is read every few minutes.
 */
export interface HistorySource {
  collect(ctx: AdapterContext): Promise<PastSession[]>;
}

export interface Ports {
  worktrees: WorktreeSource;
  codeHost: CodeHost;
  tickets: TicketSource;
  sessions: SessionSource;
  history: HistorySource;
}

export type PortName = keyof Ports;
