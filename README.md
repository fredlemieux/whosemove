<p align="center"><img src="assets/icon-256.png" width="128" height="128" alt="whosemove: an amber pawn among grey pawns"></p>

<h1 align="center">whosemove</h1>

<p align="center"><b>What needs you next</b>, ranked, across pull requests, tickets, local worktrees and coding-agent sessions.</p>

<p align="center"><a href="https://fredlemieux.github.io/whosemove/"><b>Website</b></a> · <a href="#install">Install</a> · <a href="docs/DASHBOARD.md">Dashboard guide</a> · <a href="docs/ADAPTERS.md">Adapters</a></p>

When you run several branches and several AI agents at once, the hard part is knowing whose move it is. `work next` answers that in one list:

- reviews you owe
- PRs where CI broke or a reviewer asked for changes
- agents waiting on your answer
- approved PRs ready to merge
- tickets that have gone quiet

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

The same list runs live on a tablet next to your keyboard, with [`work serve`](#the-dashboard-work-serve):

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/dashboard-dark.png">
  <img src="assets/readme/dashboard-light.png" width="800" alt="The whosemove dashboard on a tablet: a header with back and forward arrows, Jump to…, Tools and a focus switcher on All, counters under it; an agent waiting on you glows with its question, another is paused on a usage limit, needs as tiles, your PRs below">
</picture></p>

**Everything is joined on the ticket key** in the branch name (`ABC-12-paginate` → `ABC-12`). A ticket, its worktrees, its PRs and the agent working in it become one item. A worktree whose branch has no key (an app's generated name, like `user/f3lm5`) joins the item of the PR it's working on: the one whose head commit is among its latest commits (`git` worktrees), so even unpushed commits on top keep it there.

## Contents

- [Why a plain CLI](#why-a-plain-cli)
- [Install](#install)
- [Commands](#commands)
- [Whose move is a review?](#whose-move-is-a-review)
- [The dashboard: `work serve`](#the-dashboard-work-serve)
- [Factories: a feature, laid out](#factories-a-feature-laid-out)
- [Focus: work and side projects apart](#focus-work-and-side-projects-apart)
- [Handing work to an agent](#handing-work-to-an-agent)
- [Adapters](#adapters)
- [Claude Code hook](#claude-code-hook-optional)
- [Configuration reference](#configuration-reference)
- [Development](#development)

## Why a plain CLI

- **One tool for you and your agents.** You run `work next` in a terminal; an agent runs `work status --json` from inside its session. Tell your agent "there's a `work` command" and it sees the same queue you do.
- **Deterministic, zero tokens.** Working out what needs you is plain API calls and git, not a model. Tokens go on the work, not on finding it.
- **Opens each item where it lives.** `work go <n>` opens a PR in the browser (on macOS, focusing its tab if it's already open), focuses an agent's terminal tab, or opens a stale branch's worktree. [Browser details](docs/AGENTS.md#opening-an-item-work-go).
- **Or hands it to an agent.** `work go <n> --session` starts (or refocuses) an agent for that item, with a prompt that fits it: review this PR, address these comments, fix this CI failure.

## Install

Needs [Bun](https://bun.sh) 1.1+. macOS and Linux; Windows is not supported (commands run through `sh`).

```sh
git clone https://github.com/fredlemieux/whosemove ~/dev/whosemove
cd ~/dev/whosemove && bun install
ln -s "$PWD/src/cli.ts" ~/.local/bin/work      # anywhere on your PATH
mkdir -p ~/.config/work && cp work.config.example.json ~/.config/work/config.json
```

Edit `~/.config/work/config.json` (or point `WORK_CONFIG` at another file), starting with your repos under `worktrees`. See [Adapters](#adapters).

### Updating

```sh
work update
```

This fast-forwards your clone to the latest version and reinstalls dependencies if they changed. It refuses, and changes nothing, if the clone is on another branch, has uncommitted edits or has local commits that aren't on GitHub.

- **You're told when there's a new version.** Once a day `work next` and `work board` check in the background (never waiting on the network) and show a dim `⬆ update available` line. `work serve` checks when it starts, then daily and whenever you press **Refresh**, and the dashboard shows **⬆ Update** in its header.
- **A running server keeps its version.** After you update, the header says **⬆ Restart work serve** (within five minutes). Press it and the server restarts in place, with the same arguments, port and pairing; the page reconnects by itself. A server restarted this way has no terminal: it writes to `~/.cache/work/serve.log`, and `work serve stop` stops it.
- **⬆ Update installs it for you.** When a newer version is published the header says **⬆ Update**: press it and the server does what `work update` does, then restarts into the new version. If the install can't be updated (uncommitted changes, another branch, no network) it says why and carries on as it was.
- **What's new.** `work update` lists what the new version brings under "New" and "Fixed", and after a restart into a new version the dashboard shows the same list once per device.
- **Turn the checks off** with `"updateCheck": false` or `WORK_NO_UPDATE_CHECK=1`. The restart reminder stays, since it needs no network.

Your config, secrets and caches live outside the clone (`~/.config/work`, your `.env` files, `~/.cache/work`), so updating never touches them.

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
     --focus F                  next, board and status: only what focus F claims (see Focus below)
work serve [--host H] [--port P] live dashboard for a tablet or phone
     --focus F                  the focus a page opens on until it picks one
work serve stop [--port P]      stop a running work serve, even one whose terminal is closed
work serve restart [--port P]   restart one in place: same arguments, port and pairing
work update                     update this install to the latest version
```

Results are cached for `cacheTtlSeconds`; `--refresh` forces a fresh pull.

**Addressing an item:**

| Form | Means | Use it for |
|---|---|---|
| `<n>` | the number from the last `work next`, so it means what you saw | typing by hand |
| `<KEY>` | a ticket key (any case), resolved against a fresh list, so it can't drift when the ranking changes. A key that needs nothing right now still reaches its PR or worktree | scripts and agents, e.g. `work go ABC-123 -s` |
| `pr:N` | any open PR of yours or awaiting your review, including ones waiting on reviewers. `#N` works too if your shell doesn't treat `#` as a comment, and so does a bare number bigger than the list | a PR with no need right now |

### Building on it: scripts and GUIs

Everything `work` shows and does is available as JSON, so a menu-bar app, an editor panel or a web page can sit on top without reimplementing anything.

**Read:** `work status --json` is the whole snapshot:

| Field | What it holds |
|---|---|
| `needs` | ranked, each with `kind`, `detail`, `priority` and a `target` |
| `items`, `reviewRequests`, `myPrs`, `sessions` | everything the needs were worked out from |
| `features` | each configured [factory](#factories-a-feature-laid-out). `work next` and `work board` skip them. A factory that failed to read says so in its own `warnings` |
| `errors` | any port adapter that failed |
| `schemaVersion` | changes when the shape does |

**Act:** `work go <KEY|pr:N> [-s] --json` does the action and prints what it did. Add `--dry-run` to get the same answer without doing it. Address items by key or PR number, since positions can change between calls.

```json
{ "ok": true, "dryRun": false, "itemKey": "ABC-123",
  "need": { "kind": "ci", "detail": "app #42 CI failing", "priority": 3 },
  "action": "focus-session", "ref": "workspace:7", "why": "already launched 2026-12-01 11:40" }
```

- `action` is one of `open-url`, `focus-session`, `open-worktree`, `launch-session` (with `workDir`, `launchDir`, `prompt`, `command` and the new session's `ref`), `cd`, or `none`.
- On failure it prints `{ "ok": false, "error": "..." }` and exits 1.
- With `--json`, `-s` never runs an agent in the calling process: it needs a sessions adapter that can open sessions.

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

## The dashboard: `work serve`

`work serve` runs a small server that pushes the same state to a web page, live. Put it on an iPad, or any phone or tablet, next to your keyboard. **The full tour, chip by chip, is in the [dashboard guide](docs/DASHBOARD.md).**

| Panel | What it does |
|---|---|
| **Agents** | Agents waiting on you glow with their question, longest wait first. Tap one to see its terminal and answer it from the tablet. |
| **Needs you** | Big tiles. Tap one to do `work go` on your computer, or **▶ Agent** to start an agent with its playbook. |
| **Your PRs** | Stacks stay together. Ready PRs go green with **Squash & merge**, failing ones red with **↻ Rerun failed**. |
| **Counters** | Agents waiting, reviews, CI red, changes, to merge, on reviewers. Tap one to narrow its list. |

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/inbox-dark.png">
  <img src="assets/readme/inbox-light.png" width="800" alt="The agent inbox: the agent's terminal showing its question, quick keys 1 to 4, arrows, Tab, Esc and Enter, and a reply box">
</picture></p>
<p align="center"><i>The agent inbox: answer an agent from the tablet, without touching your computer.</i></p>

- **Live.** Sessions update the moment the Claude Code hook records a change; PRs and tickets refresh every `serve.refreshSeconds`.
- **Light or dark.** It follows the device's theme. The button at the right of the header steps through system, light and dark, and each device remembers its own choice.
- **Upright or on a phone.** At 820px wide or less (an iPad held upright, a phone), the panels stack into one column.
- **Jump to… (⌘K).** The search field in the header, or ⌘K (Ctrl+K), opens one overlay for getting anywhere:
  - **Empty**, it lists the last places you visited on this device, every [tool](docs/ADAPTERS.md#tools-other-local-apps-one-tap-away) with whether it's answering, and the views: Your moves, the factory list, each factory, and Orbit on a factory's picture.
  - **Type** to find a ticket by its key or title, on Your moves or on any factory's line, or a tool or a view. ↑ ↓ pick one and Enter goes there.
  - **Start with `>`** for commands, only those that make sense where you are: Refresh now, Check for updates (or Update when there is one), Restart server, Orbit or God's-eye, Fold the line, and Copy current URL.
  - **Tools** in the header opens it on just the tools. A tool on show is named there instead, lit.
  - **On a phone** the search field shrinks to its icon and the Tools button leaves the header (tools are still in the overlay), and the overlay fills the screen.
- **Back and Forward.** ‹ and › beside the name, or ⌃- and ⌃⇧- on a Mac (Alt+← and Alt+→ elsewhere), step through the places you've been, the same steps as the browser's own Back and Forward.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/jump-dark.png">
  <img src="assets/readme/jump-light.png" width="800" alt="Jump to… open over the dashboard with nothing typed: recent places (two factories, a ticket, the factory list), the Great Scott tool with its green dot, and the views">
</picture></p>
<p align="center"><i>Jump to… with nothing typed: where you've been, your tools and every view, a keypress away.</i></p>

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-dark.png">
  <img src="assets/readme/phone-light.png" width="260" alt="The dashboard on a phone: back and forward arrows and a search icon, the focus switcher on All, counters, then agents waiting with their questions, then the first Needs you tile">
</picture></p>

### What you need

- The [Claude Code hook](#claude-code-hook-optional), so agents and their questions show up.
- A sessions adapter that can read and type into terminals ([cmux](docs/ADAPTERS.md#built-in-adapters)) for the agent inbox. Without one, the dashboard still shows everything and `go` still works.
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

Something not working? See [If something's wrong](docs/DASHBOARD.md#if-somethings-wrong).

### Security

Anyone with the token can open things on your computer and type into your agents' terminals. In short:

- It listens on `127.0.0.1` unless you choose a host. Keep it on a private network such as Tailscale; never bind it to a public interface.
- Every API call needs the token (`~/.config/work/serve-token`, owner-only). Delete it to issue a new one, and do so if it ever leaks.
- The page sends **actions, never commands**, and typing only reaches a live agent.

The full list of safeguards is in the [dashboard guide](docs/DASHBOARD.md#security).

## Factories: a feature, laid out

A **factory** is a feature whose tickets whosemove lays out in waves, showing who holds each next step. Point it at a Jira query, a Shortcut objective, or any other source through a `command` adapter:

```json
"features": [
  { "name": "Checkout v2", "adapter": "jira", "jql": "parent in (CHK-1, CHK-2)" }
]
```

With at least one factory configured, the dashboard's header gains a **Your moves | Factory** toggle. **Factory** lists every factory with its tickets by state, how many are done, its waves, the length of its critical path and its warnings:

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/overview-dark.png">
  <img src="assets/readme/overview-light.png" width="800" alt="The Factory list: three factories, two of them read, each with a bar of its tickets by state, done count, waves, critical path length and warnings; the third not read yet">
</picture></p>

**Open one** and you get the **god's-eye view**: the whole feature as one picture, a column per wave and a lane per group, with the critical path in gold. Four tiles above it say whose move it is, what is stuck and why, what to start next, and how long the critical path is.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/gods-eye-dark.png">
  <img src="assets/readme/gods-eye-light.png" width="800" alt="The god's-eye view of Checkout v2: tiles for whose move, stuck, start next and critical path; below, tickets in wave columns and group lanes, the critical path outlined in gold">
</picture></p>

**Hover or tap a ticket** to light what it waits on and what waits on it:

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/gods-eye-hover-dark.png">
  <img src="assets/readme/gods-eye-hover-light.png" width="800" alt="The god's-eye view with one ticket selected: its blockers and the tickets it blocks stay lit while the rest dims">
</picture></p>

**A ticket's ›** opens its own view: its way down the line, what it needs and unblocks, its PRs and its agents, and the past sessions that worked on it:

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/ticket-dark.png">
  <img src="assets/readme/ticket-light.png" width="800" alt="One ticket's view: its stations from Build to Review to Merge, whose move it is, what it needs and unblocks, its PR, then its agent and the session that built it, each with a chip that opens it in Great Scott">
</picture></p>

**Orbit** is an Easter egg, off until you set `"serve": { "orbit": true }`. It charts the same factory as a solar system: shipping is the sun, each wave a ring falling inward, each ticket a planet as big as its points, and the critical path a gold spiral:

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/orbit-dark.png">
  <img src="assets/readme/orbit-light.png" width="800" alt="The orbit chart: rings for waves around a sun, tickets as planets, the critical path as a gold spiral into the sun, and a key to the chart">
</picture></p>

On a phone, a factory becomes a board: a column per wave, each card saying whose move it is and why. Every view has its own address, so it can be linked to and survives a reload.

How every view works is in the [dashboard guide](docs/DASHBOARD.md#factories). How to configure one is in [Adapters](docs/ADAPTERS.md#factories).

## Focus: work and side projects apart

Work and side projects all land on one page until you name **focuses**. Each one claims part of the work:

```json
"focus": {
  "work":     { "repos": ["acme/*", "shop", "billing"], "tickets": true },
  "side":     ["hobbit/*", "garden-shed"],
  "personal": { "noRepo": true }
}
```

- **A list** is repo matchers. `owner/*` or `owner/name` matches a code-host repo, and a bare name matches a local repo (a `worktrees.repos` key). `*` works anywhere within a name.
- **The object form** takes `repos`, plus `noRepo: true` to claim what is tied to no repo at all (an agent in a notes folder, say), and `tickets: true` to claim a ticket with no PR or worktree yet.
- **Something shows in a focus when any repo it's tied to matches.** A PR goes by its repo, a worktree by its local repo, and an item by all of its PRs, worktrees and agents. An agent goes by the repo its folder is in (a worktree, or the repo's own checkout) and by its item's repos. A need goes by its PR, its agent or its item.
- **A ticket nobody has started** has no repo to go by, so it shows only in a focus that says `tickets: true`. Once it has a PR or a worktree, its repo decides.
- **A factory** shows where its tickets' repos match, or where it says: `"focus": "work"` (or a list) on the factory wins. A factory with no PR or worktree yet counts as tickets.
- **Matching nothing** hides something from every focus but **All**. Each focus says how much it hides, so nothing goes quietly.

On the dashboard, a switcher beside the counters goes between **All** and each focus, in config order. It only appears once `focus` is set. The counters, lists, factories and the tab's title all follow the focus. The choice is kept on the device and in the address (`?focus=side`), so a bookmark opens on it. In the terminal, `work next --focus side` lists that focus only, numbered as the whole list is, so `work go <n>` still opens the item you saw.

## Handing work to an agent

`work go <n> --session` first looks for an agent already working on that item and goes to it. Otherwise it starts one with the **playbook** for that kind of need. With no extra config it starts `claude "<prompt>"` in the repo's main checkout and checks nothing out, so your git state is never touched.

```json
"playbooks": {
  "review":  "/code-review {url}",
  "changes": "Address the review comments on {url}. {where}",
  "ci":      null
},
"agent":    { "command": "claude {prompt}", "launchDir": "~/my-agent-home" },
"checkout": { "strategy": "worktree", "path": "~/dev/worktrees/{repoName}/{branch}" }
```

| Key | What it sets |
|---|---|
| `playbooks` | a prompt per kind of need; `null` turns one off. Slash commands and skills work |
| `agent.command` | how to start your agent: `codex {prompt}`, `aider --message {prompt}`, … |
| `agent.launchDir` | start the agent somewhere other than the code |
| `checkout.strategy` | `none` (default), `worktree` (a git worktree per PR), or `command` (your own script) |

Before it starts an agent inside someone else's PR, `work` checks whether the PR changes Claude Code config (`.claude/`, `CLAUDE.md`, `.mcp.json`), and stops if it does.

Placeholders, checkout details and the config check are all in the [agents guide](docs/AGENTS.md).

## Adapters

`work` reads from five **ports**. Each port names an **adapter** in config; everything else in that block is the adapter's options.

| Port | What it supplies | Built-in adapters |
|------|------------------|-------------------|
| `worktrees` | local branches you are working on | `git`, `command` |
| `codeHost` | your open PRs and reviews requested from you | `github`, `command`, `none` |
| `tickets` | tickets assigned to you | `jira`, `command`, `none` |
| `sessions` | coding-agent sessions and whether they wait on you | `cmux`, `claude-hook`, `command`, `none` |
| `history` | past agent sessions, so a factory ticket lists the ones that worked on it | `claude-transcripts` (default), `none` |

A failing adapter never stops the others: its error is shown under the list and the rest still works.

**`command` plugs in anything.** Every port has one: it runs a shell command and reads JSON from its stdout, so you can connect Linear, GitLab, tmux or an internal tracker, in any language, without touching this repo.

```json
"tickets": {
  "adapter": "command",
  "run": "linear-cli issues --mine --json | jq '[.[] | {key: .identifier, title, status: .state, url}]'",
  "browseUrl": "https://linear.app/acme/issue"
}
```

The [adapters guide](docs/ADAPTERS.md) covers each adapter's options, the JSON each `command` prints, and the rest:

- [secrets](docs/ADAPTERS.md#secrets-envfile-and-env): `envFile` and `env`
- [session apps](docs/ADAPTERS.md#session-apps) such as Conductor
- [tools](docs/ADAPTERS.md#tools-other-local-apps-one-tap-away): other local web apps, one tap away
- [factories](docs/ADAPTERS.md#factories)
- [history](docs/ADAPTERS.md#history-past-agent-sessions): past agent sessions on a factory's tickets
- [writing a built-in adapter](docs/ADAPTERS.md#writing-a-built-in-adapter)

## Claude Code hook (optional)

`hooks/session-state.ts` records each Claude Code session's state (working, asking, blocked on a permission, paused on a usage limit, finished) so `work next` can show what an agent is asking. Register it in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "PreToolUse":  [{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "PostToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts", "async": true }] }],
    "Notification": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "Stop":        [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }],
    "SessionEnd":  [{ "hooks": [{ "type": "command", "command": "bun ~/dev/whosemove/hooks/session-state.ts" }] }]
  }
}
```

- **It never blocks and prints nothing.**
- **`PostToolUse` runs for every tool**, so approving a permission prompt clears "needs permission" as soon as the next tool finishes. `async` keeps it off the agent's critical path, and it writes nothing unless the state changes.
- **A session counts as asking** when its last message ends in a question or a numbered list of options.
- **A session counts as paused** when its turn ends on a usage or rate limit (`StopFailure` with `rate_limit`, or the transcript's last entry being that error). It shows as "paused · usage limit, resets 22:00", or without the time when the message gives none, in its own calm colour. It isn't your move, and a new prompt, a finished tool or Claude Code carrying on at the reset clears it. Once the reset has passed with nothing carrying it on, it counts as finished, and one with no reset time, having nothing to wait for, becomes your move when cmux says it waits. Any other API error ends the turn as finished. Without `StopFailure` registered, an agent stopped on a limit stays "at work".
- **State files** live in `~/.cache/work/sessions` (`WORK_SESSIONS_DIR` to move them).

## Configuration reference

| Key | Default | Meaning |
|-----|---------|---------|
| `keyPattern` | `^(?:[\w-]+/)?([A-Z][A-Z0-9]+-\d+)` | regex for the ticket key in a branch name; first capture group is the key |
| `staleAfterHours` | `48` | an In Progress item with no commits for this long is stale |
| `cacheTtlSeconds` | `60` | how long a snapshot is reused |
| `worktrees` / `codeHost` / `tickets` / `sessions` / `history` | `git` / `github` / `none` / `none` / `claude-transcripts` | adapter per port, see [Adapters](docs/ADAPTERS.md) |
| `history.maxAgeDays` | `60` | how far back a factory ticket's past sessions go, see [History](docs/ADAPTERS.md#history-past-agent-sessions) |
| `features` | `[]` | factories, see [Factories](docs/ADAPTERS.md#factories) |
| `focus` | none | named slices of the work, such as work and side projects, see [Focus](#focus-work-and-side-projects-apart) |
| `sessions.apps` | every app (`["conductor"]`) | desktop apps whose agents open in the app, see [Session apps](docs/ADAPTERS.md#session-apps) |
| `tools` | `{}` | other local web apps, see [Tools](docs/ADAPTERS.md#tools-other-local-apps-one-tap-away) |
| `playbooks` / `agent` / `checkout` | built-in prompts / `claude {prompt}` / `none` | `work go --session`, see the [agents guide](docs/AGENTS.md) |
| `updateCheck` | `true` | daily background check for a new version (`work serve` also checks on **Refresh**) |
| `serve` | `{ "host": "127.0.0.1", "port": 7777, "refreshSeconds": 60, "quietAfterMinutes": 60, "orbit": false }` | `work serve`, see below |
| `requiredApprovals` | `1` | approvals after which a review asked of you becomes optional; a number or `{ "owner/name": 2, "*": 1 }` |

**`serve`:**

- `host`: `"tailscale-https"` (recommended) is your tailnet over HTTPS via `tailscale serve`; `"tailscale"` is plain http on the Tailscale IP; the default `"127.0.0.1"` is this computer only.
- `quietAfterMinutes`: how long an agent goes without activity before it folds into the dashboard's Quiet row.
- `orbit`: `true` puts the Orbit chart beside God's-eye on a factory's page. It's an Easter egg, so it's off by default.
- `focus`: the focus a page opens on until that device picks one. `work serve --focus` overrides it. Default: All.

**Environment:**

| Variable | What it sets |
|---|---|
| `WORK_CONFIG` | config path |
| `WORK_CACHE` | snapshot path |
| `WORK_SESSIONS_DIR` | hook state |
| `WORK_HISTORY_INDEX` | the index of past sessions (a cache, safe to delete) |
| `WORK_LEDGER` | sessions `--session` launched |
| `WORK_PROMPTS_DIR` | prompt files |
| `WORK_UPDATE_STATE` | last update check |
| `WORK_SERVE_TOKEN_FILE` | dashboard token |
| `WORK_NO_UPDATE_CHECK=1` | no update check |

## Development

```sh
bun test
bun run typecheck
```

The dashboard has browser tests too. They serve the real page from a snapshot the real engine builds out of stub data, and check it in headless Chromium:

```sh
bunx playwright install --only-shell chromium   # once
bun run test:ui
```

`test:ui` runs each file in `test/ui/` in a process of its own, runs them all even when one fails, and fails at the end if any did. One process stops getting pages from the browser after a hundred or so of these tests, so they can't all share one.

CI (`.github/workflows/ci.yml`) runs the typecheck and both suites on every push to main and every pull request.

`bun run readme-shots` retakes the screenshots in `assets/readme/`, dark and light, from the made-up data in `scripts/readme-shots/`.

## License

MIT
