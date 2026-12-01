<p align="center"><img src="assets/icon-256.png" width="128" height="128" alt="whosemove: an amber pawn among grey pawns"></p>

<h1 align="center">whosemove</h1>

<p align="center"><b>What needs you next</b>, ranked, across pull requests, tickets, local worktrees and coding-agent sessions.</p>

When you run several branches and several AI agents at once, the hard part is knowing whose move it is. `work next` answers that in one list: reviews you owe, PRs where CI broke or a reviewer asked for changes, agents waiting on your answer, approved PRs ready to merge, and tickets that have gone quiet.

```
Needs you · 6 · updated just now

  1  ⏳ REVIEW   ABC-41     Rename the events channel    app #873 by teammate
  2  ✋ CHANGES  ABC-12     Paginate the issues endpoint app #870 changes requested by reviewer
  3  🔴 CI       ABC-17     Split the readings table     app #864 CI failing
  4  💬 AGENT    ABC-20     Add audit log                asks: Which retention period?
  5  ✅ MERGE    ABC-9      Cache tenant lookups         app #861 approved, green
  6  💤 STALE    ABC-3      Export to CSV                no commits for 4d, still In Progress

Your PRs · 3

  👉 #870  ABC-12  Paginate the issues endpoint  changes requested by reviewer
  ⌛ #861  ABC-9   Cache tenant lookups          review pending from teammate · 2d

  work go <n> to jump
```

Everything is joined on the **ticket key** in the branch name (`ABC-12-paginate` → `ABC-12`), so a ticket, its worktrees, its PRs and the agent working in it become one item.

## Commands

```
work next [--all] [--refresh]   ranked list of things waiting on you (--all includes stale)
work board [--refresh]          every work item by stage
work go <n>                     jump to item n: opens the PR, or focuses the agent's session
work status --json [--refresh]  the full snapshot, for other tools
```

Results are cached for `cacheTtlSeconds`; `--refresh` forces a fresh pull.

## Install

Needs [Bun](https://bun.sh) 1.1+.

```sh
git clone <this repo> ~/dev/whosemove
cd ~/dev/whosemove && bun install
ln -s "$PWD/src/cli.ts" ~/.local/bin/work      # anywhere on your PATH
mkdir -p ~/.config/work && cp work.config.example.json ~/.config/work/config.json
```

Edit `~/.config/work/config.json` (or point `WORK_CONFIG` at another file).

## Adapters

`work` reads from four **ports**. Each port names an **adapter** in config; everything else in that block is the adapter's options.

| Port | What it supplies | Built-in adapters |
|------|------------------|-------------------|
| `worktrees` | local branches you are working on | `git`, `command` |
| `codeHost` | your open PRs and reviews requested from you | `github`, `command`, `none` |
| `tickets` | tickets assigned to you | `jira`, `command`, `none` |
| `sessions` | coding-agent sessions and whether they wait on you | `cmux`, `claude-hook`, `command`, `none` |

A failing adapter never stops the others: its error is shown under the list and the rest still works.

### Secrets: `envFile` and `env`

Any adapter accepts `envFile`, a path or list of paths to `.env` files. Their variables are loaded for that adapter only, so tokens stay out of `config.json` and you can reuse `.env` files you already keep elsewhere. Variables already set in your shell take precedence, as with dotenv.

Adapters that read secrets take `env`, which renames the variables they look for:

```json
"tickets": {
  "adapter": "jira",
  "baseUrl": "https://acme.atlassian.net",
  "envFile": ["~/.secrets/work.env"],
  "env": { "email": "ACME_JIRA_USER", "token": "ACME_JIRA_TOKEN" }
}
```

### Built-in adapters

**`git`** (worktrees): `repos: { "short-name": "~/path/to/repo" }`. Lists every worktree of each repo except `main`/`master`.

**`github`** (codeHost): `query` adds search qualifiers, e.g. `"org:acme"` or `"repo:acme/app"`. Uses the [`gh` CLI](https://cli.github.com) and its login; a `GH_TOKEN` from an `envFile` also works.

**`jira`** (tickets): Jira Cloud REST API with an [API token](https://id.atlassian.com/manage-profile/security/api-tokens). Options: `baseUrl` (or `JIRA_BASE_URL`), `jql` (default: assigned to you, not done), `env: { baseUrl, email, token }` (defaults `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`).

**`cmux`** (sessions): workspaces in [cmux](https://cmux.dev) plus its "waiting for input" notifications, upgraded by the Claude Code hook below where it has run. `work go` focuses the workspace. Options: `agentRecentHours` (default 24), `claudeHook` (default `true`).

**`claude-hook`** (sessions): sessions from the Claude Code hook alone, for any terminal. `work go` prints the session's directory.

**`none`**: the port stays empty.

### `command`: plug in anything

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
| `codeHost` | `{ myPrs: [PR], reviewRequests: [PR] }`, PR = `{ **repo** ("owner/name"), **number**, **title**, **url**, **branch**, draft, reviewDecision ("APPROVED" \| "CHANGES_REQUESTED" \| "REVIEW_REQUIRED"), ci ("SUCCESS" \| "FAILURE" \| "ERROR" \| "PENDING"), author, reviews: [{ author, state, submittedAt }], lastCommitAt (ISO), requestedReviewers: [login] }` |
| `sessions` | `[{ **cwd**, title, waiting (bool), question, workspaceRef }]` |

A `sessions` command adapter can also make `work go` jump, with `{ref}`, `{path}` and `{name}` filled in shell-quoted:

```json
"sessions": {
  "adapter": "command",
  "run": "~/bin/my-sessions --json",
  "focus": "tmux switch-client -t {ref}",
  "open": "tmux new-window -c {path} -n {name}"
}
```

### Writing a built-in adapter

An adapter is a factory that takes its options and returns an object with `collect(ctx)` (see `src/adapters/types.ts`). `ctx.env` is the process environment merged with the adapter's `envFile`. Register it in `src/adapters/registry.ts` and add tests next to the others in `test/`.

## Claude Code hook (optional)

`hooks/session-state.ts` records each Claude Code session's state (working, asking, blocked on a permission, finished) so `work next` can show what an agent is asking. Register it in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "PreToolUse":  [{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "PostToolUse": [{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "Notification": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "Stop":        [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "SessionEnd":  [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }]
  }
}
```

The hook never blocks and prints nothing. A session counts as asking when its last message ends in a question or a numbered list of options. State files live in `~/.cache/work/sessions` (`WORK_SESSIONS_DIR` to move them).

## Configuration reference

| Key | Default | Meaning |
|-----|---------|---------|
| `keyPattern` | `^(?:[\w-]+/)?([A-Z][A-Z0-9]+-\d+)` | regex for the ticket key in a branch name; first capture group is the key |
| `staleAfterHours` | `48` | an In Progress item with no commits for this long is stale |
| `cacheTtlSeconds` | `60` | how long a snapshot is reused |
| `worktrees` / `codeHost` / `tickets` / `sessions` | `git` / `github` / `none` / `none` | adapter per port |

Environment: `WORK_CONFIG` (config path), `WORK_CACHE` (snapshot path), `WORK_SESSIONS_DIR` (hook state).

## Development

```sh
bun test
bun run typecheck
```

## License

MIT
