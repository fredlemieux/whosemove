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

And the same on a tablet next to your keyboard, live, with [`work serve`](#a-dashboard-on-your-tablet-work-serve):

<p align="center"><img src="assets/dashboard.png" width="800" alt="The whosemove dashboard on a tablet: agents waiting on you glow with their question, needs as tiles, your PRs below, counters across the top"></p>

Everything is joined on the **ticket key** in the branch name (`ABC-12-paginate` → `ABC-12`), so a ticket, its worktrees, its PRs and the agent working in it become one item. A worktree on a branch with no key (an app's generated name, like `user/f3lm5`) joins the item of the PR it's working on: the one whose head commit is among its latest commits (`git` worktrees), so even unpushed commits on top keep it there.

## Why a plain CLI

- **One tool for you and your agents.** You run `work next` in a terminal; an agent runs `work status --json` from inside its session. Tell your agent "there's a `work` command" and it can see the same queue you do.
- **Deterministic, zero tokens.** Working out what needs you is plain API calls and git, not a model. Tokens are spent on the work, not on finding it.
- **Opens each item where it lives.** `work go <n>` opens a PR in the browser, focuses an agent's terminal tab, or opens a stale branch's worktree. On macOS a PR already open in your default browser gets its tab focused instead of a new one. This works with any browser whose AppleScript dictionary can list and switch tabs (Safari, Chrome and most Chromium browsers, Arc, Ardia); with others, such as Firefox, links open as usual. The first time, macOS asks on the Mac to let the app running work control the browser: allow it, or turn it on later in System Settings → Privacy & Security → Automation. Until then links open in a new tab and the dashboard says why.
- **Or hands it to an agent.** `work go <n> --session` starts (or refocuses) an agent session for that item with a prompt that fits it: review this PR, address these review comments, fix this CI failure.

## Whose move is a review?

GitHub's overall review status hides approvals as soon as anyone requests changes, so `work` reads the individual reviews:

| Situation | Shown as |
|---|---|
| Nobody has reviewed; or someone's change request was addressed and nobody approved; or approved but the repo needs more approvals | ⏳ REVIEW, top |
| You requested changes (or approved) earlier and are asked again | ⏳ REVIEW, "re-review" |
| Someone's change request is newer than the last commit | ⏸️ waiting on the author |
| Enough approvals (stale ones count, and are labelled) | 👍 REVIEW+, low, naming who moves next |
| Requested only through a team | ⏳ REVIEW, below individual requests |

Change requests from bots (e.g. CodeRabbit) block like anyone's. On your own PRs they show as 🤖 BOT, with their own `bot-changes` playbook.

## Commands

```
work next [--all] [--refresh]   ranked list of things waiting on you (--all includes stale)
work board [--refresh]          every work item by stage
work go <n|KEY|pr:N>            open an item where it lives: the PR, the agent's tab, the worktree
work go <...> --session | -s    find or start an agent session for it, with its playbook prompt
     --dry-run                  show what go would do (with -s: where and the exact prompt), change nothing
     --json                     print the result as JSON instead of text
     --trust-pr                 launch even though the PR changes Claude Code config
     --new                      start a fresh session even if one is already running for the item
work status --json [--refresh]  the full snapshot, for other tools and agents
work serve [--host H] [--port P] live dashboard for a tablet or phone (see below)
work update                     update this install to the latest version
```

Results are cached for `cacheTtlSeconds`; `--refresh` forces a fresh pull.

### Building on it: scripts and GUIs

Everything `work` shows and does is available as JSON, so a menu-bar app, an editor panel or a web page can sit on top without reimplementing anything:

- **Read:** `work status --json` is the whole snapshot: `needs` (ranked, with `kind`, `detail`, `priority` and a `target`), `items`, `reviewRequests`, `myPrs`, `sessions`, `features` (each configured [factory](#factories-a-features-tickets-and-what-blocks-what), read along with the rest, though `work next` and `work board` skip them), and `errors` from any port adapter that failed. A factory that failed to read says so in its own `warnings`, not in `errors`. `schemaVersion` changes when the shape does.
- **Act:** `work go <KEY|pr:N> [-s] --json` does the action and prints what it did; add `--dry-run` to get the same answer without doing it. Address items by key or PR number, since positions can change between calls.

```json
{ "ok": true, "dryRun": false, "itemKey": "ABC-123",
  "need": { "kind": "ci", "detail": "app #42 CI failing", "priority": 3 },
  "action": "focus-session", "ref": "workspace:7", "why": "already launched 2026-12-01 11:40" }
```

`action` is one of `open-url`, `focus-session`, `open-worktree`, `launch-session` (with `workDir`, `launchDir`, `prompt`, `command` and the new session's `ref`), `cd`, or `none`. On failure it prints `{ "ok": false, "error": "..." }` and exits 1. With `--json`, `-s` never runs an agent in the calling process: it needs a sessions adapter that can open sessions.

`<n>` is a number from the last `work next`, so it means what you saw. `<KEY>` is a ticket key (any case), resolved against a fresh list, so it can't drift when the ranking changes: the safer form for scripts and agents, e.g. `work go ABC-123 -s`. A key that needs nothing right now still reaches its PR or worktree. `pr:N` (or `#N`, if your shell doesn't treat `#` as a comment) goes to any open PR of yours or awaiting your review, including ones in "Your PRs" that are waiting on reviewers; a bare number bigger than the list is read the same way.

## A dashboard on your tablet: `work serve`

`work serve` runs a small server that pushes the same state to a web page, live. Put it on an iPad (or any phone or tablet) next to your keyboard:

- **Agents** waiting on you glow, with their question, longest wait first. Then the ones working or just done, most recent first; agents with no activity for an hour fold into **Quiet**. Tap one to see its terminal, press `1` / `2` / `3`, arrows, Enter or Esc, or type (or dictate) a reply. It goes straight into that agent's tab, without touching your computer. An agent running in a desktop app such as [Conductor](https://conductor.build) carries the app's name and opens in that app on your computer instead (see [Session apps](#session-apps)).
- **Needs you** as big tiles. Tap one to do `work go` on your computer; each tile says where that goes (**→ PR**, **→ agent**). A tile with a PR also has a **PR** chip that opens the PR whatever the tile goes to (its own link, else the item's latest open PR). Tap **▶ Agent** to start a session with its playbook. When the item already has an agent (in cmux, or in a session app), the chip reads **Agent** and goes to it, and **+ New** starts another with the playbook (tap twice: it can check out a worktree). With more than one, the chip reads **Agent ×2** (in amber, on PR rows too) and opens a list of them, most needing you first (waiting, then working, then idle), so you pick which one; the list can also start a new one. An agent in a plain terminal outside cmux counts too and is listed as **outside cmux**: the dashboard can't open it, so a tap says where it runs.
- **Your PRs**: each row shows the PR's title, with **DRAFT** on drafts. A PR based on another of yours sits indented under it (**on #123**), so a stack always stays together, bottom first; `work next` shows stacks the same way. Tap a row to open the PR. If an agent is on it, the **Agent** chip (glowing when it's waiting) opens that agent's inbox. Like a Needs you tile, it has **▶ Agent** to start one when none is on it, or **+ New** beside the one that is, with the playbook for the PR's need, or the `waiting` playbook when it has none (off by default, so set `playbooks.waiting` to get them on every row). A PR that's ready to merge (approved, CI green or none, no changes asked since your last push, not a draft, merging straight into the repo's default branch (a merge in a stack takes every open PR below with it, which may be a colleague's), and the code host itself would merge it: for GitHub, its merge state is clean, so a required check that never reported, an open thread or a conflict holds it back and its status says which) is green and sits at the top, its stack with it, with a **Squash & merge** chip: tap twice and the code host squash-merges it (for `github`, through GitHub's asynchronous merge API, the one GitHub requires for a PR in a stack; it uses the branch's merge queue if there is one, and the toast says whether it merged, joined the queue, or is still going). A PR already in the queue is as good as done: it says **in the merge queue**, is tagged **QUEUED**, is dimmed and sits at the bottom. It has no chips, apart from an agent already on it. Its CI belongs to the queue now, so a failing check neither turns it red nor puts it in Needs you. It stays on the list until it merges, so if the queue drops it, it comes back as an ordinary row. Through a queue, the merge isn't pinned to a commit, since GitHub won't take one there; the queue runs the checks again on what it merges. Since the list can be minutes old, the server first asks the code host for the PR as it is now and merges only if it's still ready, pinned to the commit it checked, so a push in between stops the merge. No CI result counts as passed only when the branch it merges into has none either; otherwise its checks just haven't started. A PR whose CI is failing is bright red, with a **↻ Rerun failed** chip: one tap reruns the failed jobs on its latest commit (for `github`, of each GitHub Actions workflow whose latest run failed, as GitHub's "Re-run failed jobs" does). A check from outside GitHub Actions can't be rerun this way, so the toast names it instead. When no rule requires an approval (a repo that gates merges with a check instead), GitHub reports no review decision, so the latest reviews decide it, as GitHub's own merge box does: a person's open change request, else a person's approval; bots don't count. A PR whose stack below has merged, but which still merges into that PR's branch, says **#123 below it merged · retarget to main**, is your move, gets a **RETARGET** tile in Needs you, and has no merge chip: GitHub would happily merge it into that finished branch. GitHub only moves it to main itself when that branch is deleted, and a merge through a merge queue doesn't delete it. Its **↪ Retarget to main** chip does it in two taps, after asking the code host again that the PR below really merged. A PR with merge conflicts is amber, says **has merge conflicts**, and gets a **CONFLICTS** tile in Needs you, whose **▶ Agent** has a playbook that merges the base in and resolves them (not for a queued PR, which is the queue's, or one whose stack below merged, which is retargeted first). A PR with review comments nobody has resolved has an orange outline and says how many (**3 unresolved comments**).
- **Counters** across the top: agents waiting, reviews, CI red, changes, to merge, PRs waiting on reviewers.
- **Light or dark**: the dashboard follows the device's theme. The small button at the right of the header steps through system, light and dark, and each device remembers its own choice.

<p align="center"><img src="assets/dashboard-inbox.png" width="800" alt="The agent inbox: the agent's terminal, quick keys 1 to 4, arrows, Tab, Esc and Enter, and a reply box"></p>

Sessions update the moment the Claude Code hook records a change; PRs and tickets refresh every `serve.refreshSeconds`. Tap a counter to narrow its list (tap again for everything); tap **Agents waiting** to open the first waiting agent. An agent counts as waiting when it asked you something, or finished its turn and cmux shows it as needing input.

### What you need

- The [Claude Code hook](#claude-code-hook-optional), so agents and their questions show up.
- A sessions adapter that can read and type into terminals ([cmux](#built-in-adapters)) for the agent inbox. Without one, the dashboard still shows everything and `go` still works.
- [Tailscale](https://tailscale.com) on the computer and the tablet, signed in to the same tailnet, with MagicDNS on (the default).

### Set up a tablet (once)

1. In the [Tailscale admin console](https://login.tailscale.com/admin/dns), under **DNS → HTTPS Certificates**, click **Enable**. Leave **Funnel** off: it would put the dashboard on the public internet. The certificate makes the machine's `ts.net` name public in certificate transparency logs, so rename the machine in Tailscale first if its name gives away more than you'd like.
2. Tell `work` to serve over Tailscale HTTPS, in `~/.config/work/config.json`:
   ```json
   "serve": { "host": "tailscale-https" }
   ```
3. Run `work serve`. It prints a QR code (and the link, also copied on macOS).
4. Scan the QR code with the tablet's camera, then **Share → Add to Home Screen** for a full-screen app.

Keep `work serve` running in a terminal tab. The tablet's screen stays on while the dashboard is open (a ☀ shows in the corner).

```sh
work serve                         # uses serve.host from your config
work serve --host tailscale-https  # https://<machine>.<tailnet>.ts.net, tailnet only (recommended)
work serve --host tailscale        # plain http on the Tailscale IP: works, but the screen can sleep
work serve --host 127.0.0.1        # this computer only (the default with no config)
```

With `tailscale-https`, `work serve` listens on `127.0.0.1` and runs `tailscale serve` (never Funnel) for as long as it runs; Ctrl-C stops both. To open the dashboard on the computer itself, use the **On this computer** link it prints (`http://127.0.0.1:7777/…`).

### If something's wrong

- **No QR code**: it's listening on `127.0.0.1`, which a tablet can't reach. Set `serve.host` as above.
- **`tailscale: Serve is not enabled on your tailnet`**: open the link it prints, or do step 1. It starts by itself once enabled.
- **The `ts.net` page won't load on the computer itself**: normal. Tailscale serves HTTPS to your other devices, and the computer may not resolve or reach its own `ts.net` name. Use the **On this computer** link instead.
- **Safari says the connection isn't verified**, or `work serve` warns about the HTTPS certificate: Tailscale couldn't get the certificate from Let's Encrypt. A VPN that handles your DNS (often a work VPN) can stop Tailscale's lookups. Disconnect it for a minute and restart `work serve`; once issued, the certificate works with the VPN back on. It lasts 90 days and Tailscale renews it in the last month, so `work serve` warns when it's under 30 days.
- **No ☀ (the screen sleeps)**: the page is on plain `http`, or the tablet is in Low Power Mode.
- **Changed the host or machine name**: the address changed, so scan the new QR code and add it to the Home Screen again (delete the old icon).

**Security.** Anyone with the token can open things on your computer and type into your agents' terminals, so:

- It listens on `127.0.0.1` unless you choose a host. Use a private network such as [Tailscale](https://tailscale.com) (encrypted, nothing exposed to the internet); don't bind it to a public interface.
- Every API call needs the token (`~/.config/work/serve-token`, owner-only; delete it to issue a new one).
- The page sends **actions, never commands**: `go` on an item, a key from a fixed list (no Cmd shortcuts), or printable text into an agent session the Claude Code hook recorded.
- **Typing only reaches a live agent.** Right before every key or reply, `work` checks that the agent (`claude` by default; cmux option `agentProcesses`) is the foreground process in that tab. If the agent has exited, the tab is just a shell where text would run as a command, so it refuses and sends nothing.
- **No shell shortcut.** A reply starting with `!` is refused, because Claude Code runs it as a shell command without review.
- **The token is as powerful as your terminal.** Even with those checks, whoever holds it can ask your agents to do anything they're allowed to do. Keep it on Tailscale, and delete `~/.config/work/serve-token` if it ever leaks.

Reading and typing into terminals needs a sessions adapter that supports it (`cmux` does).

## Handing work to an agent: `--session`

`work go <n> --session` looks for agents already working on that item: one `work` launched earlier, one running in the item's worktree, or one inside a session app such as Conductor (unless its workspace is archived). If there are any, it goes to the most active one (waiting on you first, then working, then idle, and among equals the one whose state changed last), and opens it where it runs. It sends it nothing: the playbook's prompt is only for a new session. Otherwise it starts one with the **playbook** for that kind of need.

With no extra config it starts `claude "<prompt>"` in the repo's main checkout (or the current directory) and checks nothing out, so your git state is never touched. The review prompt then tells the agent to read the change with `gh pr diff` rather than trusting whatever branch you are on.

```json
"playbooks": {
  "review":  "/code-review {url}",
  "changes": "Address the review comments on {url}. {where}",
  "ci":      null
},
"agent":    { "command": "claude {prompt}", "launchDir": "~/my-agent-home" },
"checkout": { "strategy": "worktree", "path": "~/dev/worktrees/{repoName}/{branch}" }
```

- **tools**: other local web apps shown as a tab or opened from a button, with links from agents and PRs; see [Tools](#tools-other-local-apps-one-tap-away).
- **playbooks**: a prompt per kind of need (`review`, `review-approved`, `changes`, `bot-changes`, `ci`, `conflicts`, `stale`, `merge`, and `waiting` for your own PR reached with `pr:N` while it waits on reviewers; off by default), merged over the defaults; `null` turns one off. Placeholders: `{url} {repo} {number} {branch} {author} {title} {key} {worktree}`, and `{where}`, a sentence saying whether the PR's code really is at `{worktree}`. Slash commands and skills work, since a playbook is just the text you would type.
- **agent.command**: how to start your agent. `{prompt}`, `{promptFile}` (the prompt written to a file), `{worktree}` and `{launchDir}` are filled shell-quoted. Examples: `codex {prompt}`, `aider --message {prompt}`, `claude "$(cat {promptFile})"`.
- **agent.launchDir**: start the agent somewhere other than the code, e.g. a home directory whose config should always apply. For Claude Code, add the code with `--add-dir`, **after** the prompt: `"claude {prompt} --add-dir {worktree}"`. `--add-dir` takes several directories, so a prompt placed after it would be read as another directory; `work` refuses a command like that.
- **checkout.strategy**: `none` (default; work in the repo as it is), `worktree` (a git worktree per PR: someone else's PR is fetched by `pull/<n>/head` and checked out detached, in a folder ending `-pr<n>` unless `checkout.path` uses `{number}`, and a folder left from an earlier review is moved to the PR's latest commit (it refuses one with uncommitted changes or on a branch); your own branch tracks origin and an existing local branch is never reset), or `command` (`checkout.run` is your own script; it prints the directory to use). `checkout.repos` maps `owner/name` to a local clone when the repo name alone doesn't match `worktrees.repos`.

Where the session opens is up to the `sessions` adapter: a new cmux workspace, a tmux window via a `command` adapter's `open` template (`{command}` is the agent command), or, with no adapter that can open sessions, right here in your current terminal.

### Which Claude config applies?

Claude Code loads project config from the directory it starts in: `CLAUDE.md`, `.claude/settings.json` (including **hooks, which run shell commands without asking**) and `.mcp.json`. When the agent starts inside a checkout of someone else's PR, that is **their branch's** config. A worktree inherits trust from your main checkout, so there is no trust prompt.

So when `work` is about to start an agent inside a PR checkout for a review, it first checks whether the PR changes `.claude/`, any `CLAUDE.md` or `.mcp.json`. If it does, it stops and lists the files. Read them, then re-run with `--trust-pr`, or set `agent.launchDir` so the agent starts outside the checkout: Claude Code does not load hooks or settings from `--add-dir` directories (and loads their `CLAUDE.md` only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`).

## Install

Needs [Bun](https://bun.sh) 1.1+.

```sh
git clone <this repo> ~/dev/whosemove
cd ~/dev/whosemove && bun install
ln -s "$PWD/src/cli.ts" ~/.local/bin/work      # anywhere on your PATH
mkdir -p ~/.config/work && cp work.config.example.json ~/.config/work/config.json
```

Edit `~/.config/work/config.json` (or point `WORK_CONFIG` at another file).

### Updating

```sh
work update
```

Pulls the latest version into your clone (fast-forward only) and reinstalls dependencies if they changed. It refuses, and changes nothing, if the clone is on another branch, has uncommitted edits or has local commits that aren't on GitHub.

Once a day `work next` and `work board` check for a new version in the background and show a dim `⬆ update available` line when there is one. They never wait on the network. `work serve` checks when it starts and then once a day: it prints the same line, and the dashboard shows **⬆ Update** in its header. A running server keeps serving the version it started with, so once you've updated, the header says **⬆ Restart work serve** (within five minutes) until you restart it. Turn the checks off with `"updateCheck": false` or `WORK_NO_UPDATE_CHECK=1`; the restart reminder stays, since it needs no network.

Your config, secrets and caches live outside the clone (`~/.config/work`, your `.env` files, `~/.cache/work`), so updating never touches them.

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

**`github`** (codeHost): `query` adds search qualifiers, e.g. `"org:acme"` or `"repo:acme/app"`. `ignoreChecks` lists checks by name that don't count towards a PR's CI, e.g. `["Approval Gate"]` for a gate that fails until the PR is approved: CI is then worked out from the other checks, so the PR shows green (or running) instead of red when only that one fails. Uses the [`gh` CLI](https://cli.github.com) and its login; a `GH_TOKEN` from an `envFile` also works.

**`jira`** (tickets): Jira Cloud REST API with an [API token](https://id.atlassian.com/manage-profile/security/api-tokens). Options: `baseUrl` (or `JIRA_BASE_URL`), `jql` (default: assigned to you, not done), `env: { baseUrl, email, token }` (defaults `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`).

**`cmux`** (sessions): workspaces in [cmux](https://cmux.dev) plus its "waiting for input" notifications, upgraded by the Claude Code hook below where it has run. `work go` focuses the workspace and, when the Claude Code hook has recorded it, the agent's own tab inside it. Options: `agentRecentHours` (default 24), `claudeHook` (default `true`).

**`claude-hook`** (sessions): sessions from the Claude Code hook alone, for any terminal. `work go` prints the session's directory.

**`none`**: the port stays empty.

### Session apps

Some agents run inside a desktop app rather than a terminal tab. The Claude Code hook still records them, so they show up, but there is no tab to focus. A **session app** recognises its own agents by folder and gives each one a link that opens it in the app. `work go` and the dashboard then open the agent there.

**`conductor`**: agents in a [Conductor](https://conductor.build) workspace open in that workspace. `work` reads Conductor's local database (read-only) for each workspace's folder, name and state, and shows the workspace's name in place of the folder. Each workspace appears once, whichever of its chats was most recent, or the one waiting on you. Archived workspaces are shown greyed out. You can't read or type into these agents from the dashboard: Conductor draws its own chat, not a terminal.

Apps are on by default, and each finds nothing when it isn't installed. Choose them with `apps` in the `sessions` block, e.g. `"apps": []` to turn them off. Agents in a terminal tab are never handed to an app. The server only opens links that match an app's own pattern (for Conductor, `conductor://workspace?id=<uuid>`), built from the app's data, never from a request.

To add an app, implement `SessionApp` in `src/adapters/apps.ts` (one `find(cwd)` function) and add its link pattern to `APP_URLS`.

### Tools: other local apps, one tap away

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

- **`show: "tab"`** puts the tool in the header. Tapping it shows the tool under whosemove's own header, so **whosemove** (top left, outlined while a tool is open) or any counter takes you straight back, and the tool stays loaded behind it. **`show: "button"`** (the default) opens it in a browser tab of its own instead.
- **`links`** put a chip on rows that takes you to the right page in the tool: `agent` on each agent (`{sessionId}`, `{project}`: Claude Code's folder name for the agent's directory, `{cwd}`), `worktree` on each PR with a worktree here (`{path}`, `{branch}`, `{pathHash}`: the first 12 hex digits of the path's SHA-1), `ticket` on a factory ticket's own view, as **Open in <tool>** (`{feature}`: the factory's name, `{key}`: the ticket's key). The server builds each link from your config and what it collected, never from the request.
- A tool only appears while it answers, so a colleague without it never sees it.
- **On a phone or tablet**, a tool's address on your computer means nothing, so by default its tab, button and links open it **on your computer** instead. Add **`"remote": true`** to use it on the tablet too: the server passes it through on a separate port (with `tailscale-https`, `https://<machine>.<tailnet>.ts.net:8443`), so its pages never share an origin with the dashboard's token. Every path there carries a key made from your token for that tool alone. The tool's page has to load what it needs by relative paths. Only set it for tools you'd let your tablet use: anyone with the dashboard's token can use them.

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
| `codeHost` | `{ myPrs: [PR], reviewRequests: [PR] }`, PR = `{ **repo** ("owner/name"), **number**, **title**, **url**, **branch**, base (the branch it merges into; groups stacked PRs), draft, reviewDecision ("APPROVED" \| "CHANGES_REQUESTED" \| "REVIEW_REQUIRED"), ci ("SUCCESS" \| "FAILURE" \| "ERROR" \| "PENDING"), author, reviews: [{ author, state, submittedAt }], lastCommitAt (ISO), requestedReviewers: [login] }` |
| `sessions` | `[{ **cwd**, title, waiting (bool), question, workspaceRef }]` |

A `sessions` command adapter can also make `work go` jump, with `{ref}` (and `{surface}`, the tab, when known), `{path}` and `{name}` filled in shell-quoted:

```json
"sessions": {
  "adapter": "command",
  "run": "~/bin/my-sessions --json",
  "focus": "tmux switch-client -t {ref}",
  "open": "tmux new-window -c {path} -n {name}"
}
```

### Factories: a feature's tickets and what blocks what

A **factory** is a feature whose tickets whosemove lays out in waves, with who holds each next step. List them under `features`. Each one names an adapter and takes that adapter's options. One on the same adapter as the `tickets` port uses that port's `baseUrl`, `envFile` and `env`. `work serve` reads each factory every `refreshSeconds` (default 300, at least 30) while a dashboard is open. `work status --json` reads them too, but `work next` and `work board` don't. `stations` optionally lists the steps its tickets pass through.

```json
"features": [
  { "name": "Checkout v2", "adapter": "jira", "jql": "parent in (CHK-1, CHK-2)", "refreshSeconds": 300 }
]
```

- **`jira`** only reads. It takes the tickets the factory's `jql` finds, and their "is blocked by" links; a blocker outside the query is shown as outside the feature. A ticket's group is its parent epic, its owner is its assignee, and its size comes from `sizeField` or else the field named "Story Points". A flagged ticket is held, for the reason in its latest flag comment. `linkType` (default `"Blocks"`) names the link type that means "blocks".
- **`command`** prints `{ tickets: [{ key, title, status, statusCategory, url, group, outside, size, station, holds: [{ reason, url }], owner }], links: [{ blocker, blocked }] }`. Each ticket needs a `key` and a `title`, and each link a `blocker` and a `blocked`; the rest are optional. Only `statusCategory: "done"` counts as done.

A source other than Jira, like Trello or Linear, can feed a factory through a `command` adapter that prints `{ tickets, links }`. Its keys must be what your branches are named after, because whosemove finds a ticket's work by branches and worktrees that start with its key.

With at least one factory configured, the dashboard's header gains a **Your moves | Factory** toggle. Factory lists every factory with its tickets by state, how many are done, its waves, the length of its critical path and its warnings. Opening one reads it straight away and shows the **god's-eye view**: the whole factory as one picture, a column per wave and a lane per group, each ticket coloured by its state, with its station, how many tickets it still waits on and its points. The critical path is drawn in gold, and the heaviest chain by points is dotted when it's a different one.

- **Four tiles** above the picture say whose move it is, what is stuck and why, what to start next (ready tickets, ranked by how many they free) and how long the critical path is.
- **Hovering** a ticket lights what it waits on and what waits on it. On a touch screen the first tap selects a ticket and lights the same links, and the second tap goes.
- **A ticket opens its PR**, or its ticket when it has none. Its key always opens the ticket, and its **›** opens the ticket's view: its way down the line, what it needs and unblocks, its PRs and its agents.
- **Keys | Titles** switches the cards between keys alone and keys with titles. The choice is remembered on that device.
- **`/`** searches by key or title, and Enter jumps to the first match.
- **God's-eye | Orbit** swaps the picture for a chart of the same factory, and nothing else: the tiles, the line, the selection and a ticket's view stay as they are. The choice is remembered on that device.
- **The line** under the picture has a bay for each station and one for tickets on hold. A bay or a wave's heading zooms to its tickets, and Escape steps back out.

In **Orbit**, shipping is the sun. Wave 1 is the outermost ring and each later wave a ring closer in, so work falls inward as its blockers land. Each group has a sector of the chart, as wide as the group is crowded. A ticket is a planet, as big as its points and coloured by its state: a blocked one is still an outline, one at a station has a ring, a held one is eclipsed by a dark disc, and a done one is a pale disc. The critical path is a gold spiral into the sun, and a blocker outside the factory is a comet beyond the outer ring, its tail toward the ticket it holds up. Hovering and tapping light the same links and open the same things as in god's-eye; a ring's numeral lists its wave. The rings drift slowly, and stop while a ticket is under the pointer or selected. **Pause drift** stops them, and they never move when the device asks for reduced motion. A chart of more than 14 tickets names a planet by its number alone when every ticket is in one project, and shows a title only for the ticket that is lit.

A window narrower than 700px or shorter than 500px, like a phone, gets a board instead: a column per wave, each card saying whose move it is and why.

A need on Your moves whose ticket is in a factory carries a chip that opens it there. The address says where you are, so it can be linked to and survives a reload: `#factory`, `#factory=Checkout%20v2`, and `#factory=Checkout%20v2&ticket=CHK-7` for one ticket's view (on the board, its card).

### Writing a built-in adapter

An adapter is a factory that takes its options and returns an object with `collect(ctx)` (see `src/adapters/types.ts`). `ctx.env` is the process environment merged with the adapter's `envFile`. Register it in `src/adapters/registry.ts` and add tests next to the others in `test/`.

## Claude Code hook (optional)

`hooks/session-state.ts` records each Claude Code session's state (working, asking, blocked on a permission, finished) so `work next` can show what an agent is asking. Register it in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "PreToolUse":  [{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "PostToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts", "async": true }] }],
    "Notification": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "Stop":        [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "SessionEnd":  [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }]
  }
}
```

The hook never blocks and prints nothing. `PostToolUse` runs for every tool so that approving a permission prompt clears "needs permission" as soon as the next tool finishes; `async` keeps it off the agent's critical path, and it writes nothing unless the state changes. A session counts as asking when its last message ends in a question or a numbered list of options. State files live in `~/.cache/work/sessions` (`WORK_SESSIONS_DIR` to move them).

## Configuration reference

| Key | Default | Meaning |
|-----|---------|---------|
| `keyPattern` | `^(?:[\w-]+/)?([A-Z][A-Z0-9]+-\d+)` | regex for the ticket key in a branch name; first capture group is the key |
| `staleAfterHours` | `48` | an In Progress item with no commits for this long is stale |
| `cacheTtlSeconds` | `60` | how long a snapshot is reused |
| `worktrees` / `codeHost` / `tickets` / `sessions` | `git` / `github` / `none` / `none` | adapter per port |
| `features` | `[]` | factories, see [Factories](#factories-a-features-tickets-and-what-blocks-what) |
| `sessions.apps` | every app (`["conductor"]`) | desktop apps whose agents open in the app, see [Session apps](#session-apps) |
| `playbooks` / `agent` / `checkout` | built-in prompts / `claude {prompt}` / `none` | `work go --session`, see above |
| `updateCheck` | `true` | daily background check for a new version |
| `serve` | `{ "host": "127.0.0.1", "port": 7777, "refreshSeconds": 60, "quietAfterMinutes": 60 }` | `work serve`; `quietAfterMinutes` = how long an agent goes without activity before it folds into the dashboard's Quiet row; host `"tailscale-https"` (recommended) = your tailnet over HTTPS via `tailscale serve`, `"tailscale"` = plain http on the Tailscale IP, default `"127.0.0.1"` = this computer only |
| `requiredApprovals` | `1` | approvals after which a review asked of you becomes optional; a number or `{ "owner/name": 2, "*": 1 }` |

Environment: `WORK_CONFIG` (config path), `WORK_CACHE` (snapshot path), `WORK_SESSIONS_DIR` (hook state), `WORK_LEDGER` (sessions `--session` launched), `WORK_PROMPTS_DIR` (prompt files), `WORK_UPDATE_STATE` (last update check), `WORK_SERVE_TOKEN_FILE` (dashboard token), `WORK_NO_UPDATE_CHECK=1` (no update check).

Platforms: macOS and Linux. Windows is not supported (commands run through `sh`).

## Development

```sh
bun test
bun run typecheck
```

The dashboard's Your PRs rows have browser tests too. They serve the real page from a snapshot the real engine builds out of stub PRs, and check each kind of row in headless Chromium:

```sh
bunx playwright install --only-shell chromium   # once
bun run test:ui
```

`test:ui` runs each file in `test/ui/` in a process of its own, runs them all even when one fails, and fails at the end if any did. One process stops getting pages from the browser after a hundred or so of these tests, so they can't all share one.

CI (`.github/workflows/ci.yml`) runs the typecheck and both suites on every push to main and every pull request.

## License

MIT
