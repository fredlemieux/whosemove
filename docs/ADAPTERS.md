# Adapters

`work` reads from five **ports**. Each port names an **adapter** in config; everything else in that block is the adapter's options.

| Port | What it supplies | Built-in adapters |
|------|------------------|-------------------|
| `worktrees` | local branches you are working on | `git`, `command` |
| `codeHost` | your open PRs and reviews requested from you | `github`, `command`, `none` |
| `tickets` | tickets assigned to you | `jira`, `command`, `none` |
| `sessions` | coding-agent sessions and whether they wait on you | `cmux`, `claude-hook`, `command`, `none` |
| `history` | past agent sessions, so a factory ticket lists the ones that worked on it | `claude-transcripts` (default), `none` |

A failing adapter never stops the others: its error is shown under the list and the rest still works.

- [Secrets: `envFile` and `env`](#secrets-envfile-and-env)
- [Built-in adapters](#built-in-adapters)
- [Session apps](#session-apps)
- [Tools: other local apps, one tap away](#tools-other-local-apps-one-tap-away)
- [`command`: plug in anything](#command-plug-in-anything)
- [Factories](#factories)
- [History: past agent sessions](#history-past-agent-sessions)
- [Writing a built-in adapter](#writing-a-built-in-adapter)

## Secrets: `envFile` and `env`

**`envFile`**: any adapter accepts a path or list of paths to `.env` files.

- Their variables are loaded for that adapter only, so tokens stay out of `config.json` and you can reuse `.env` files you already keep elsewhere.
- Variables already set in your shell take precedence, as with dotenv.

**`env`**: adapters that read secrets take it to rename the variables they look for:

```json
"tickets": {
  "adapter": "jira",
  "baseUrl": "https://acme.atlassian.net",
  "envFile": ["~/.secrets/work.env"],
  "env": { "email": "ACME_JIRA_USER", "token": "ACME_JIRA_TOKEN" }
}
```

## Built-in adapters

### `git` (worktrees)

`repos: { "short-name": "~/path/to/repo" }`. Lists every worktree of each repo except `main`/`master`.

### `github` (codeHost)

Uses the [`gh` CLI](https://cli.github.com) and its login; a `GH_TOKEN` from an `envFile` also works.

| Option | Meaning |
|---|---|
| `query` | search qualifiers to add, e.g. `"org:acme"` or `"repo:acme/app"` |
| `ignoreChecks` | checks, by name, that don't count towards a PR's CI. E.g. `["Approval Gate"]` for a gate that fails until the PR is approved: CI is then worked out from the other checks, so the PR shows green (or running) instead of red when only that one fails |

### `jira` (tickets)

The Jira Cloud REST API with an [API token](https://id.atlassian.com/manage-profile/security/api-tokens).

| Option | Meaning |
|---|---|
| `baseUrl` | or `JIRA_BASE_URL` |
| `jql` | default: assigned to you, not done |
| `env` | `{ baseUrl, email, token }`, defaults `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` |

### `cmux` (sessions)

Workspaces in [cmux](https://cmux.dev) plus its "waiting for input" notifications, upgraded by the [Claude Code hook](../README.md#claude-code-hook-optional) where it has run. `work go` focuses the workspace and, when the hook has recorded it, the agent's own tab inside it.

| Option | Default |
|---|---|
| `agentRecentHours` | 24 |
| `claudeHook` | `true` |
| `agentProcesses` | `["claude"]`: the processes that count as a live agent before the dashboard types into a tab |
| `cmuxPath` | found for you: the cmux CLI, e.g. `"~/bin/cmux"` |

**Finding the cmux CLI.** cmux only puts `cmux` on PATH inside its own terminals, so `work serve` started anywhere else (another terminal app, in the background, or restarted from the dashboard) may not see it. `work` looks for it in this order and keeps the first it finds:

1. `cmuxPath`, when set. If it isn't an executable, the sessions list shows that as an error and actions fail with it.
2. `cmux` on PATH.
3. The CLI inside the app: `/Applications/cmux.app/Contents/Resources/bin/cmux`, then `~/Applications/cmux.app/Contents/Resources/bin/cmux`.

When there's none, the dashboard lists no cmux workspaces, and focusing, reading or typing into a tab fails with `cmux not found: install cmux (https://cmux.dev), or set "cmuxPath" in the sessions block of your config to its CLI`.

### `claude-hook` (sessions)

Sessions from the Claude Code hook alone, for any terminal. `work go` prints the session's directory.

### `none`

The port stays empty.

## Session apps

Some agents run inside a desktop app rather than a terminal tab. The Claude Code hook still records them, so they show up, but there is no tab to focus. A **session app** recognises its own agents by folder and gives each one a link that opens it in the app. `work go` and the dashboard then open the agent there.

**`conductor`**: agents in a [Conductor](https://conductor.build) workspace open in that workspace.

- **Read-only.** `work` reads Conductor's local database for each workspace's folder, name and state, and shows the workspace's name in place of the folder.
- **One row per workspace**, whichever of its chats was most recent, or the one waiting on you.
- **Archived workspaces** are shown greyed out.
- **No inbox.** You can't read or type into these agents from the dashboard: Conductor draws its own chat, not a terminal.

**Turning them on and off.** Apps are on by default, and each finds nothing when it isn't installed. Choose them with `apps` in the `sessions` block, e.g. `"apps": []` to turn them off. Agents in a terminal tab are never handed to an app.

**Links are safe.** The server only opens links that match an app's own pattern (for Conductor, `conductor://workspace?id=<uuid>`), built from the app's data, never from a request.

**To add an app**, implement `SessionApp` in `src/adapters/apps.ts` (one `find(cwd)` function) and add its link pattern to `APP_URLS`.

## Tools: other local apps, one tap away

Other web apps running on your computer, such as a session replayer or a diff reviewer, can sit alongside the dashboard without whosemove changing them. List them under `tools`:

```json
"tools": {
  "great-scott": {
    "name": "Great Scott", "url": "http://127.0.0.1:4777", "show": "tab", "remote": true,
    "links": { "agent": "/#/{project}/{sessionId}/timeline", "ticket": "/#run={feature}&ticket={key}" }
  },
  "worktree-review": {
    "name": "Review", "url": "http://localhost:4747",
    "links": { "worktree": "/#/{pathHash}" }
  }
}
```

Every tool is listed under **Tools** in the header, which opens [Jump to…](../README.md#the-dashboard-work-serve) on the tools, and in Jump to…'s own list.

**`show`:**

- **`"tab"`** shows the tool under whosemove's own header, which names it on the Tools button. **whosemove** (top left, outlined while a tool is open), any counter, or picking the tool again takes you straight back, and the tool stays loaded behind it.
- **`"button"`** (the default) opens it in a browser tab of its own instead.

**`open`** (for a `"button"` tool) is a shell command that opens the tool on your computer in place of a browser tab, for a tool you've installed as a web app. `{url}` is filled with the page to open, quoted, so don't put quotes around it yourself. The command has to return within ten seconds, as macOS `open` does. For a web app installed from Chrome on macOS: `"open": "open -na 'Google Chrome' --args --app-id=<the app's id> --app-launch-url-for-shortcuts-menu-item={url}"`, where the id is `CrAppModeShortcutID` in the app's `Info.plist` under `~/Applications/Chrome Apps.localized/`. On a phone or tablet a `remote` tool still opens there, through the pass-through.

**`links`** put a chip on rows that takes you to the right page in the tool. The server builds each link from your config and what it collected, never from the request.

| Link | Shown on | Placeholders |
|---|---|---|
| `agent` | each agent, and each past session on a factory ticket | `{sessionId}`; `{project}`: the folder in `~/.claude/projects` that holds the agent's transcript, named after the directory it started in; `{cwd}` (live agents only) |
| `worktree` | each PR with a worktree here | `{path}`, `{branch}`; `{pathHash}`: the first 12 hex digits of the path's SHA-1 |
| `ticket` | a factory ticket's own view, as **Open in &lt;tool&gt;** | `{feature}`: the factory's name; `{key}`: the ticket's key |

**A tool that isn't answering** is greyed out in the list, saying so, and its chips on rows only appear while it answers.

**On a phone or tablet**, a tool's address on your computer means nothing, so by default its tab, button and links open it **on your computer** instead. Add **`"remote": true`** to use it on the tablet too:

- The server passes it through on a separate port (with `tailscale-https`, `https://<machine>.<tailnet>.ts.net:8443`), so its pages never share an origin with the dashboard's token.
- Every path there carries a key made from your token for that tool alone.
- The tool's page has to load what it needs by relative paths.
- Only set it for tools you'd let your tablet use: anyone with the dashboard's token can use them.

## `command`: plug in anything

Every port has a `command` adapter. It runs a shell command line and reads JSON from its stdout, so you can connect Linear, GitLab, tmux, an internal tracker or anything else in whatever language you like, without touching this repo. Missing optional fields get sensible defaults; a missing required field is reported by name.

```json
"tickets": {
  "adapter": "command",
  "run": "linear-cli issues --mine --json | jq '[.[] | {key: .identifier, title, status: .state, url}]'",
  "browseUrl": "https://linear.app/acme/issue"
}
```

Output shapes (**bold** = required):

| Port | JSON printed by `run` |
|------|-----------------------|
| `worktrees` | `[{ **repo**, **path**, **branch**, lastCommitAt (epoch ms) }]` |
| `tickets` | `[{ **key**, **title**, status, statusCategory ("new" \| "indeterminate" \| "done"), url }]` |
| `codeHost` | `{ myPrs: [PR], reviewRequests: [PR] }`, PR below |
| `sessions` | `[{ **cwd**, title, waiting (bool), question, workspaceRef }]` |

A codeHost `PR` is:

| Field | Value |
|---|---|
| **`repo`** | `"owner/name"` |
| **`number`**, **`title`**, **`url`**, **`branch`** | |
| `base` | the branch it merges into; groups stacked PRs |
| `draft` | bool |
| `reviewDecision` | `"APPROVED"` \| `"CHANGES_REQUESTED"` \| `"REVIEW_REQUIRED"` |
| `ci` | `"SUCCESS"` \| `"FAILURE"` \| `"ERROR"` \| `"PENDING"` |
| `author` | |
| `reviews` | `[{ author, state, submittedAt }]` |
| `lastCommitAt` | ISO |
| `requestedReviewers` | `[login]` |
| `comments` | `[{ author, at (ISO), bot (bool, optional) }]`: comment-only reviews and conversation comments, the author's replies included; tells a reviewer waiting on your reply from one you've answered |

A `sessions` command adapter can also make `work go` jump and open new sessions, with placeholders filled in shell-quoted:

- **`focus`** gets `{ref}`, and `{surface}` (the tab) when known.
- **`open`** gets `{path}`, `{name}`, `{command}` (the agent command to run) and `{description}`. Whatever it prints last is kept as the new session's ref, so `work` can focus it later.

```json
"sessions": {
  "adapter": "command",
  "run": "~/bin/my-sessions --json",
  "focus": "tmux switch-client -t {ref}",
  "open": "tmux new-window -P -c {path} -n {name} {command}"
}
```

## Factories

A **factory** is a feature whose tickets whosemove lays out in waves, showing who holds each next step. List them under `features`. Each one names an adapter and takes that adapter's options.

```json
"features": [
  { "name": "Checkout v2", "adapter": "jira", "jql": "parent in (CHK-1, CHK-2)", "refreshSeconds": 300 }
]
```

- **Shared settings.** A factory on the same adapter as the `tickets` port uses that port's `baseUrl`, `envFile` and `env`.
- **When it's read.** `work serve` reads each factory every `refreshSeconds` (default 300, at least 30) while a dashboard is open. `work status --json` reads them too, but `work next` and `work board` don't.
- **`focus`** optionally names the [focus](../README.md#focus-work-and-side-projects-apart) it shows in, or a list of them, whatever its tickets' repos say.
- **`stations`** optionally lists the steps its tickets pass through, in order. Without it, a factory uses the three whosemove can see for itself:

```json
"stations": [
  { "name": "Build",  "signals": ["worktree"] },
  { "name": "Review", "signals": ["pr", "review"] },
  { "name": "Merge",  "signals": ["approved"] }
]
```

| Station field | Meaning |
|---|---|
| **`name`** | required, and unique within the factory |
| `signals` | what puts a ticket there when its source doesn't say (see below). A station with none is only reached when the source names it |
| `gate` | `true` for a human gate: a ticket there is in review, and its move is its owner's |

**Signals.** A ticket with work gives one signal, the furthest it has got, so a station must list every signal it should catch. A ticket with no work yet gives none, so it's at no station unless its source names one.

| Signal | The ticket's work |
|---|---|
| `approved` | every PR approved |
| `review` | in review, with a ready PR whose CI is green |
| `pr` | an open PR, but not a green one in review: in review without green CI, or changes asked |
| `worktree` | a draft PR, a worktree or an agent, and nothing further |

A ticket whose source names its station (a `command` adapter's `station`) is at that one, whatever the signals say. A station name that isn't in the list is a warning.

### `jira`

It only reads. It takes the tickets the factory's `jql` finds, and their "is blocked by" links.

| A ticket's | Comes from |
|---|---|
| group | its parent epic |
| owner | its assignee |
| size | `sizeField`, or else the field named "Story Points" |
| hold | a flag, for the reason in its latest flag comment |

- **A blocker outside the query** is shown as outside the feature.
- **`linkType`** (default `"Blocks"`) names the link type that means "blocks".

### `shortcut`

It only reads, through Shortcut's REST API with an [API token](https://app.shortcut.com/settings/account/api-tokens) in `SHORTCUT_API_TOKEN` (rename it with `env: { token }`). It takes every story in the epics of an `objective`, or in a list of `epics`:

```json
{ "name": "Paragon", "adapter": "shortcut", "objective": 1234, "envFile": "~/.secrets/work.env" }
```

| A ticket's | Comes from |
|---|---|
| key | `sc-<story id>` |
| status | its workflow state's name |
| done | a workflow state of type done; a started state, however late, isn't |
| group | its epic |
| size | its estimate |

- **Links** are its "blocks" relationships, read from both stories, so one a story's own list leaves off still counts. A blocker outside the selection is shown as outside the feature. A story in no epic is only shown when it blocks one that is.
- **Archived stories** are left out, with their links, and so are archived epics.
- **It only feeds factories.** As the `tickets` port it refuses.
- **Branches** must carry the key, as Shortcut's GitHub integration expects (`sc-123/add-login`). The default `keyPattern` only knows Jira-style keys, so add `sc-<id>` to yours: `"keyPattern": "^(?:[\\w-]+/)?([A-Z][A-Z0-9]+-\\d+|sc-\\d+)"`.

### `command`

It prints `{ tickets, links }`:

```
{ tickets: [{ key, title, status, statusCategory, url, group, outside, size, station, holds: [{ reason, url }], owner }],
  links: [{ blocker, blocked }] }
```

- Each ticket needs a `key` and a `title`, and each link a `blocker` and a `blocked`; the rest are optional.
- Only `statusCategory: "done"` counts as done.

**A source other than Jira**, like Trello or Linear, can feed a factory this way. Its keys must be what your branches are named after, because whosemove finds a ticket's work by branches and worktrees that start with its key.

What the dashboard shows for a factory is in the [dashboard guide](DASHBOARD.md#factories).

## History: past agent sessions

A factory ticket's view lists the agent sessions that worked on it, finished ones too ([dashboard guide](DASHBOARD.md#a-tickets-view)). The `history` port finds them. It is read in the background with the factories, so `work next` and `work board` never read it.

```json
"history": { "adapter": "claude-transcripts", "maxAgeDays": 60 }
```

**How a session is matched to a ticket.** A session is on a ticket when either:

- it opened or pushed to one of the ticket's PRs, or
- a branch it ran on is one of the ticket's PR or worktree branches, or carries the ticket's key (by `keyPattern`).

Some things never count:

- `HEAD` and the repos' default branches.
- The folder it ran in alone: a folder can be used again for other work.

**Once a PR merges**, it leaves the open-PR list. A session that only pushed to it, such as an orchestrator, still matches as long as some session opened or pushed to it from a branch carrying the ticket's key. Nothing about matches is stored: the same transcripts and tickets always give the same list.

**Opening one.** A tool's `agent` link opens a past session too, with `{sessionId}` and `{project}`, the folder its transcript is really in. A link that needs `{cwd}` can't: the history keeps no folders.

**The page never gets** a session's folder, prompts or title: only its id, what it did, when it ran, and how many other PRs it had.

### `claude-transcripts` (history)

Reads the transcripts Claude Code keeps in `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`. It only reads them. A subagent's transcript is left out: it belongs to its session.

| Option | Default | Meaning |
|---|---|---|
| `dirs` | `["${CLAUDE_CONFIG_DIR:-~/.claude}/projects"]` | projects folders to read, e.g. one per Claude config |
| `maxAgeDays` | `60` | sessions last written longer ago are left out |
| `index` | `~/.cache/work/history.json` (or `WORK_HISTORY_INDEX`) | where its index goes |

From each transcript it reads only three things: when the session started, every branch it ran on, and every PR it opened or pushed to (Claude Code writes a `pr-link` line for each). It doesn't parse every line.

**Its index** is one file, `~/.cache/work/history.json`.

- **What's in it:** for each transcript, by its path: its session id, project folder, branches, PRs, start and end times, and how far it has been read. Nothing anyone wrote in a session.
- **Why it's kept:** transcripts only grow, so each read picks up where the last stopped, and only reads what was appended since.
- **Its size:** about 300 bytes per session, so around 6 MB for 15,000 sessions.
- **Its first build** reads every transcript once, which can take a while with many (tens of seconds for gigabytes of them). `work serve` doesn't wait for it: the factory shows at once, and its past sessions join it once they're read. Later reads take a second or two.
- **When it's rebuilt:** a new version of whosemove that keeps something else rebuilds it, and so does a corrupt file.
- **What's dropped:** a transcript that is gone, or older than `maxAgeDays`, leaves it on the next read.
- **It's safe to delete.** It's a cache: deleting it only costs one slower read, which rebuilds it. Nothing is lost.

**Other agents later.** The port is written so other adapters can follow, such as a `command` adapter for any agent and a `codex` adapter for Codex sessions. Each gives the same shape, one per session:

```
{ sessionId, source, project, branches: [name], prs: [{ repo, number, branch }], startedAt, endedAt }
```

`project` is whatever a session viewer finds the session by; `branch` on a PR is the branch the session was on when it opened or pushed to it.

### `none` (history)

No past sessions: ticket views list only live agents.

## Writing a built-in adapter

An adapter is a factory that takes its options and returns an object with `collect(ctx)` (see `src/adapters/types.ts`). `ctx.env` is the process environment merged with the adapter's `envFile`. Register it in `src/adapters/registry.ts` and add tests next to the others in `test/`.
