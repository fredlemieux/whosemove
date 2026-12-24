# `work go` and agent sessions

`work go` opens an item where it lives. `work go --session` hands it to a coding agent instead. This page covers both. For the command list and how to address an item, see [Commands](../README.md#commands).

- [Opening an item: `work go`](#opening-an-item-work-go)
- [Handing it to an agent: `--session`](#handing-it-to-an-agent---session)
- [Configuring it](#configuring-it)
- [Where the session opens](#where-the-session-opens)
- [Which Claude config applies?](#which-claude-config-applies)

## Opening an item: `work go`

`work go <n>` opens a PR in the browser, focuses an agent's terminal tab, or opens a stale branch's worktree.

**On macOS, a PR already open in your default browser gets its tab focused** instead of a new one.

- **Which browsers.** This works with any browser whose AppleScript dictionary can list and switch tabs: Safari, Chrome and most Chromium browsers, Arc, Ardia. With others, such as Firefox, links open as usual.
- **The first time**, macOS asks on the Mac to let the app running `work` control the browser. Allow it, or turn it on later in System Settings → Privacy & Security → Automation.
- **Until then**, links open in a new tab and the dashboard says why.

## Handing it to an agent: `--session`

`work go <n> --session` first looks for agents already working on that item:

- one `work` launched earlier;
- one running in the item's worktree;
- one inside a session app such as Conductor (unless its workspace is archived).

**If there are any**, it goes to the most active one and opens it where it runs: waiting on you first, then working, then idle, and among equals the one whose state changed last. It sends it nothing: the playbook's prompt is only for a new session.

**Otherwise** it starts one with the **playbook** for that kind of need.

**With no extra config** it starts `claude "<prompt>"` in the repo's main checkout (or the current directory) and checks nothing out, so your git state is never touched. The review prompt then tells the agent to read the change with `gh pr diff` rather than trusting whatever branch you are on.

## Configuring it

```json
"playbooks": {
  "review":  "/code-review {url}",
  "changes": "Address the review comments on {url}. {where}",
  "ci":      null
},
"agent":    { "command": "claude {prompt}", "launchDir": "~/my-agent-home" },
"checkout": { "strategy": "worktree", "path": "~/dev/worktrees/{repoName}/{branch}" }
```

### `playbooks`

A prompt per kind of need, merged over the defaults; `null` turns one off. Slash commands and skills work, since a playbook is just the text you would type.

| Playbook | For | Built in |
|---|---|---|
| `review` | a review asked of you | ✓ |
| `review-approved` | a review asked of you on a PR someone else already approved | ✓ |
| `changes` | reviewers asked for changes on your PR | ✓ |
| `bot-changes` | a code-review bot asked for changes on your PR | ✓ |
| `ci` | CI failing on your PR | ✓ |
| `conflicts` | your PR has merge conflicts with its base | ✓ |
| `stale` | a ticket gone quiet | |
| `merge` | approved and green | |
| `waiting` | your own PR reached with `pr:N` while it waits on reviewers | |

A kind with no prompt (not built in, or set to `null`) starts nothing: `work` says to add `playbooks.<kind>` to your config.

**Placeholders:** `{url} {repo} {number} {branch} {author} {title} {key} {worktree}`, and `{where}`, a sentence saying whether the PR's code really is at `{worktree}`.

### `agent.command`

How to start your agent. `{prompt}`, `{promptFile}` (the prompt written to a file), `{worktree}` and `{launchDir}` are filled shell-quoted.

Examples: `codex {prompt}`, `aider --message {prompt}`, `claude "$(cat {promptFile})"`.

### `agent.launchDir`

Start the agent somewhere other than the code, e.g. a home directory whose config should always apply.

For Claude Code, add the code with `--add-dir`, **after** the prompt: `"claude {prompt} --add-dir {worktree}"`. `--add-dir` takes several directories, so a prompt placed after it would be read as another directory; `work` refuses a command like that.

### `checkout.strategy`

| Strategy | What it does |
|---|---|
| `none` (default) | work in the repo as it is |
| `worktree` | a git worktree per PR, at `checkout.path` |
| `command` | `checkout.run` is your own script; it prints the directory to use |

**With `worktree`:**

- **Someone else's PR** is fetched by `pull/<n>/head` and checked out detached, in a folder ending `-pr<n>` unless `checkout.path` uses `{number}`.
- **A folder left from an earlier review** is moved to the PR's latest commit. It refuses one with uncommitted changes or on a branch.
- **Your own branch** tracks origin, and an existing local branch is never reset.

`checkout.repos` maps `owner/name` to a local clone when the repo name alone doesn't match `worktrees.repos`.

### `tools`

Other local web apps shown as a tab or opened from a button, with links from agents and PRs. See [Tools](ADAPTERS.md#tools-other-local-apps-one-tap-away).

## Where the session opens

That is up to the `sessions` adapter:

- a new cmux workspace;
- a tmux window via a `command` adapter's `open` template (`{command}` is the agent command);
- with no adapter that can open sessions, right here in your current terminal.

## Which Claude config applies?

Claude Code loads project config from the directory it starts in: `CLAUDE.md`, `.claude/settings.json` (including **hooks, which run shell commands without asking**) and `.mcp.json`. When the agent starts inside a checkout of someone else's PR, that is **their branch's** config. A worktree inherits trust from your main checkout, so there is no trust prompt.

So when `work` is about to start an agent inside a PR checkout for a review, it first checks whether the PR changes `.claude/`, any `CLAUDE.md` or `.mcp.json`. If it does, it stops and lists the files. Then either:

- read them, and re-run with `--trust-pr`; or
- set `agent.launchDir` so the agent starts outside the checkout. Claude Code does not load hooks or settings from `--add-dir` directories (and loads their `CLAUDE.md` only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`).
