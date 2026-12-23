# Ideas

Ideas that came up while designing whosemove and are not built yet. Each one is small enough to pick up on its own. Already shipped ideas are listed at the bottom so nobody re-proposes them.

## Queue rules

- **No reviewer assigned as a need.** `Your PRs` already shows "no reviewer assigned" as your move. It could also appear in the `work next` queue, since nobody else can unblock it.
- **Chase marker for long waits.** Flag a PR waiting on reviewers past a threshold (for example 3 days) with a chase marker, so the oldest waits stand out instead of blending into the list. Config: `chaseAfterHours`.
- **Already reviewed by you.** If your latest review is newer than the PR's last commit, the review request is stale on your side (GitHub sometimes keeps you listed). Rank it with the waiting-on-author group.
- **Rebase vs real fixes.** A force-push after a rebase changes the commit date, so it counts as "the author pushed since changes were requested". Comparing the diff (or the head SHA's tree) against the one reviewed would separate a rebase from actual fixes.

## Keys and grouping

- **Case-insensitive ticket keys.** Branches like `abc-415-thing` are missed today. Matching case-insensitively needs an exclude list so branches like `pr-1234` do not become fake tickets. Config: `keyCaseInsensitive`, `keyExclude`.
- **Labels for ad-hoc work.** Work without a ticket is keyed by branch name. A user-chosen label (set from a session, or in a small local file) would group several branches or repos under one item, for side projects and cross-repo work with no tracker.
- **Leave epics out of Ready.** Trackers often assign parent items (epics) to you. A per-adapter option to skip parent issue types would keep the Ready column to real work. For Jira this can live in the JQL; other adapters need a flag.

## Sessions

- **Scope sessions to the configured work.** Agents in unrelated folders (personal admin, side projects) show up in the queue. An option to only count sessions whose working directory is inside a configured repo or worktree root, or to show the others in a separate group.
- **Idle session sweep.** `finished` sessions with no open work could be listed by `work board` as "idle, safe to close", or closed by a `work tidy` command. Fewer open sessions means less memory and CPU, and fewer tabs to scan.
- **Orphaned worktree folders.** Folders under the worktree root whose git metadata is gone are invisible to `git worktree list` and to `git worktree prune`. A check that lists them would help keep the root clean.

## Flow

- **WIP limit.** Warn when more than N items are in Building at once (for example 3). Finishing beats starting, and the warning makes piles of half-done work visible.
- **Background refresh.** Everything runs on demand today. An optional launchd (macOS) or systemd timer running `work status` every few minutes would let other tools show a live count and notify when something new needs you. Keep it opt-in; on demand stays the default.
- **Daily routines.** A start-of-day `work next` pass (reviews first, then your PRs) and an end-of-day `work board` sweep (close idle sessions, note tomorrow's top three). Could ship as documented routines or as small commands.

## Other views on the snapshot

`work status --json` is the contract. Views read it and never write it, and act through `work go <KEY|pr:N> [-s] --json`, so the engine and the views can change separately (bump `schemaVersion` only for breaking changes).

- **A Work tab in a worktree dashboard** that reads the snapshot and hides itself when whosemove is not installed.
- **A menu bar or sidebar badge** showing the needs count, with jump-to-session.
- **Custom buttons and pages on the `work serve` dashboard** (status commands whose output is the button's value, like an OTP or a Sentry count), and a hardware deck as a second client of the same server.
- **A notes or wiki page writer** that renders the board into a markdown page for a knowledge base.
- **An orchestrator agent** that reads the snapshot on request and acts on it (reply to agents, start sessions for Ready items). The snapshot stays the single source of state; the agent does not poll.

## Features

- **Merged before the tracker moves.** A ticket counts as done only when its tracker says so, and the code host is asked only for open PRs. Asking it for each feature ticket's PRs in any state would show "merged, tracker not moved yet" instead of leaving the card in review.
- **A stricter "ready".** Today a ticket is ready once every blocker is done. A pipeline that stacks work could start a ticket once its blockers are merely settled (CI green, reviews clear): a `startWhen` option, fed by a `command` source that knows what settled means.
- **Blockers that aren't tickets.** Open questions, sign-offs and outside agreements hold tickets up too. A `command` source can already give them as outside tickets; the `jira` adapter could take a list of extra blockers per ticket from config.
- **A graph view in another app** reading `features` from the snapshot, e.g. a session replayer drawing the tickets as a flow and opening each one's agent timeline.
- **Ready tickets in `work next`**, so an orchestrator agent reading the snapshot can start sessions for them.

## Already shipped

For reference, ideas from the same discussion that are done:

- Ranked `work next` queue, `work board`, `work go`, `work status --json`
- `work go --json` and `--dry-run` for scripts and GUIs
- `work serve`: live tablet dashboard with an agent inbox (read the terminal, press keys, reply)
- Clickable ticket and PR links (OSC 8)
- Session-state hook: working / asking / blocked / finished, with the real working directory, so sessions attach to the right item
- Whose-move review logic: changes requested after the last commit waits on the author; already approved reviews ranked low
- `Your PRs` status section
- Bot reviewers get their own kind; team-only review requests rank below direct ones
- Any tracker through the `command` adapter (Linear, GitLab, internal tools)
- Features: a tab per feature with its tickets in waves, from Jira links or a `command`
