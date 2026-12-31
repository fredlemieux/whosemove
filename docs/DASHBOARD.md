# The dashboard: a guide

`work serve` pushes what needs you to a web page, live, for a tablet or phone beside your keyboard. This page goes through it panel by panel. To set it up, see [Set up a tablet](../README.md#set-up-a-tablet-once).

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/dashboard-dark.png">
  <img src="../assets/readme/dashboard-light.png" width="800" alt="The whosemove dashboard on a tablet: a header with back and forward arrows, Jump to…, Tools and a focus switcher on All, counters under it; an agent waiting on you glows with its question, another is paused on a usage limit, needs as tiles, your PRs below">
</picture></p>

- [Agents](#agents)
- [Needs you](#needs-you)
- [Your PRs](#your-prs)
- [Counters](#counters)
- [Focus](#focus)
- [Light or dark](#light-or-dark)
- [Upright or on a phone](#upright-or-on-a-phone)
- [Factories](#factories)
- [If something's wrong](#if-somethings-wrong)
- [Security](#security)

## Agents

- **Waiting on you first.** Agents waiting on you glow, with their question, longest wait first. An agent counts as waiting when it asked you something, or finished its turn and cmux shows it as needing input.
- **Then the rest.** Agents working or just done follow, most recent first. Agents with no activity for an hour (`serve.quietAfterMinutes`) fold into **Quiet**.
- **Answer from the tablet.** Tap one to see its terminal. Press `1` / `2` / `3`, arrows, Enter or Esc, or type (or dictate) a reply. It goes straight into that agent's tab, without touching your computer.
- **Agents in a desktop app** such as [Conductor](https://conductor.build) carry the app's name and open in that app on your computer instead (see [Session apps](ADAPTERS.md#session-apps)).

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/inbox-dark.png">
  <img src="../assets/readme/inbox-light.png" width="800" alt="The agent inbox: the agent's terminal showing its question, quick keys 1 to 4, arrows, Tab, Esc and Enter, and a reply box">
</picture></p>

Reading and typing into terminals needs a sessions adapter that supports it (`cmux` does).

## Needs you

Each need is a big tile.

- **Tap a tile** to do `work go` on your computer. Each tile says where that goes (**→ PR**, **→ agent**).
- **PR chip.** A tile with a PR also has a **PR** chip that opens the PR whatever the tile goes to: its own link, else the item's latest open PR.
- **▶ Agent** starts a session with the need's playbook.

When the item already has an agent (in cmux, or in a session app):

- The chip reads **Agent** and goes to it.
- **+ New** starts another with the playbook. Tap twice: it can check out a worktree.
- **With more than one**, the chip reads **Agent ×2** (in amber, on PR rows too) and opens a list of them, most needing you first (waiting, then working, then idle), so you pick which one. The list can also start a new one.
- **An agent in a plain terminal outside cmux** counts too and is listed as **outside cmux**. The dashboard can't open it, so a tap says where it runs.

## Your PRs

Each row shows the PR's title, with **DRAFT** on drafts. Tap a row to open the PR.

- **Stacks stay together.** A PR based on another of yours sits indented under it (**on #123**), bottom first. `work next` shows stacks the same way.
- **Agents.** If an agent is on it, the **Agent** chip (glowing when it's waiting) opens that agent's inbox. Like a Needs you tile, a row has **▶ Agent** to start one when none is on it, or **+ New** beside the one that is.
- **Which playbook.** The PR's need, or the `waiting` playbook when it has none. `waiting` is off by default, so set `playbooks.waiting` to get the chip on every row.

### What a row can say

| Row | Looks like | Chip |
|---|---|---|
| [Ready to merge](#ready-to-merge) | green, at the top, its stack with it | **Squash & merge** |
| [In the merge queue](#in-the-merge-queue) | **in the merge queue**, tagged **QUEUED**, dimmed, at the bottom | none, apart from an agent already on it |
| [CI failing](#ci-failing) | bright red | **↻ Rerun failed** |
| [Stack below merged](#stack-below-merged) | **#123 below it merged · retarget to main**, plus a **RETARGET** tile in Needs you | **↪ Retarget to main** |
| [Merge conflicts](#merge-conflicts) | amber, **has merge conflicts**, plus a **CONFLICTS** tile in Needs you | **▶ Agent** with a playbook that resolves them |
| Unresolved review comments | orange outline, says how many (**3 unresolved comments**) | |

### Ready to merge

A PR is ready when all of these hold:

- **Approved.** When no rule requires an approval (a repo that gates merges with a check instead), GitHub reports no review decision, so the latest reviews decide it, as GitHub's own merge box does: a person's open change request, else a person's approval. Bots don't count.
- **CI green, or none.** No CI result counts as passed only when the branch it merges into has none either; otherwise its checks just haven't started.
- **No changes asked since your last push.**
- **Not a draft.**
- **Merging straight into the repo's default branch.** A merge in a stack takes every open PR below with it, which may be a colleague's.
- **The code host itself would merge it.** For GitHub, its merge state is clean, so a required check that never reported, an open thread or a conflict holds it back, and its status says which.

**Squash & merge**: tap twice and the code host squash-merges it.

- **For `github`**, it goes through GitHub's asynchronous merge API, the one GitHub requires for a PR in a stack.
- **Merge queues.** It uses the branch's merge queue if there is one. The toast says whether it merged, joined the queue, or is still going.
- **Checked again first.** Since the list can be minutes old, the server first asks the code host for the PR as it is now and merges only if it's still ready, pinned to the commit it checked, so a push in between stops the merge.
- **Through a queue**, the merge isn't pinned to a commit, since GitHub won't take one there. The queue runs the checks again on what it merges.

### In the merge queue

A PR already in the queue is as good as done.

- **Its CI belongs to the queue now**, so a failing check neither turns it red nor puts it in Needs you.
- **It stays on the list until it merges.** If the queue drops it, it comes back as an ordinary row.

### CI failing

**↻ Rerun failed** reruns the failed jobs on its latest commit in one tap.

- **For `github`**, that is each GitHub Actions workflow whose latest run failed, as GitHub's "Re-run failed jobs" does.
- **A check from outside GitHub Actions** can't be rerun this way, so the toast names it instead.

### Stack below merged

A PR whose stack below has merged, but which still merges into that PR's branch, is your move.

- **It has no merge chip.** GitHub would happily merge it into that finished branch.
- **GitHub won't fix it for you.** It only moves the PR to main itself when that branch is deleted, and a merge through a merge queue doesn't delete it.
- **↪ Retarget to main** does it in two taps, after asking the code host again that the PR below really merged.

### Merge conflicts

The **CONFLICTS** tile's **▶ Agent** has a playbook that merges the base in and resolves them. A PR gets no CONFLICTS tile when it is:

- queued, since it's the queue's;
- one whose stack below merged, since it is retargeted first.

## Counters

Across the top: agents waiting, reviews, CI red, changes, to merge, PRs waiting on reviewers.

- **Tap a counter** to narrow its list. Tap it again for everything.
- **Tap Agents waiting** to open the first waiting agent.

**When it updates:** sessions update the moment the Claude Code hook records a change. PRs and tickets refresh every `serve.refreshSeconds`.

## Focus

With [focuses](../README.md#focus-work-and-side-projects-apart) configured, a switcher sits beside the counters: **All**, then each focus.

- **Tap a focus** to see only its agents, needs, PRs and factories. The counters and the tab's title count that focus only.
- **"4 hidden"** says how much the focus leaves out. Hover it for a breakdown, and tap it to go back to All.
- **The choice stays.** The device remembers it, and the address carries it (`?focus=side`), so a bookmark or a shared link opens on that focus.
- **A device that never chose** opens on `serve.focus` (or `work serve --focus`), else All.

## Light or dark

The dashboard follows the device's theme. The small button at the right of the header steps through system, light and dark, and each device remembers its own choice. Every screenshot in these docs follows your GitHub theme too.

## Upright or on a phone

At 820px wide or less (an iPad held upright, a phone), the panels stack into one column:

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/phone-dark.png">
  <img src="../assets/readme/phone-light.png" width="260" alt="The dashboard on a phone: back and forward arrows and a search icon, the focus switcher on All, counters, then agents waiting with their questions, then the first Needs you tile">
</picture></p>

## Factories

A **factory** is a feature whose tickets whosemove lays out in waves, showing who holds each next step. [Configure one](ADAPTERS.md#factories) and the dashboard's header gains a **Your moves | Factory** toggle.

**Factory** lists every factory with its tickets by state, how many are done, its waves, the length of its critical path and its warnings.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/overview-dark.png">
  <img src="../assets/readme/overview-light.png" width="800" alt="The Factory list: three factories, two of them read, each with a bar of its tickets by state, done count, waves, critical path length and warnings; the third not read yet">
</picture></p>

### God's-eye

Opening a factory reads it straight away and shows the **god's-eye view**: the whole factory as one picture.

- **Layout.** A column per wave and a lane per group. Each ticket is coloured by its state, with its station, how many tickets it still waits on, and its points. In a window wider than the picture needs, the waves move apart to fill it, up to twice their spacing, and the cards stay the size the window's height allows.
- **The critical path** is drawn in gold. The heaviest chain by points is dotted when it's a different one.
- **Four tiles** above the picture say whose move it is, what is stuck and why, what to start next (ready tickets, ranked by how many they free), and how long the critical path is.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/gods-eye-dark.png">
  <img src="../assets/readme/gods-eye-light.png" width="800" alt="The god's-eye view of Checkout v2: tiles for whose move, stuck, start next and critical path; below, tickets in wave columns and group lanes, the critical path outlined in gold">
</picture></p>

| Do this | And it |
|---|---|
| **Hover** a ticket | lights what it waits on and what waits on it |
| **Tap** a ticket, on a touch screen | selects it and lights the same links; a second tap goes |
| Click a **ticket** | opens its PR, or its ticket when it has none |
| Click its **key** | always opens the ticket |
| Click its **›** | opens the [ticket's view](#a-tickets-view) |
| **Keys \| Titles** | switches the cards between keys alone and keys with titles (remembered on that device) |
| **`/`** | searches by key or title; Enter jumps to the first match |
| **God's-eye \| Orbit** | there once `serve.orbit` is on: swaps the picture for [Orbit](#orbit), and nothing else: the tiles, the line, the selection and a ticket's view stay as they are (remembered on that device) |
| A **bay** on the line, or a **wave's heading** | zooms to its tickets; Escape steps back out |

**The line** under the picture has a bay for each station and one for tickets on hold.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/gods-eye-hover-dark.png">
  <img src="../assets/readme/gods-eye-hover-light.png" width="800" alt="The god's-eye view with one ticket selected: its blockers and the tickets it blocks stay lit while the rest dims">
</picture></p>

### A ticket's view

A ticket's **›** opens its own view: its way down the line, what it needs and unblocks, its PRs and its agents.

**Sessions** lists the agent sessions that worked on it before, finished or not, newest first (up to 20), from the [history port](ADAPTERS.md#history-past-agent-sessions):

- **Built it**: the session ran on the ticket's branch, or the only PR it opened or pushed to is the ticket's.
- **Orchestrated · also N other PRs**: it only opened or pushed to the ticket's PRs among others, as an orchestrator does.
- Each row says when it started and how long it ran, and has a chip for every running [tool](ADAPTERS.md#tools-other-local-apps-one-tap-away) with an `agent` link, such as a session viewer.
- With no such tool, **Copy resume** copies `claude --resume <id>` instead.
- A session that is live on the ticket is only listed with its agents.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/ticket-dark.png">
  <img src="../assets/readme/ticket-light.png" width="800" alt="One ticket's view: its stations from Build to Review to Merge, whose move it is, what it needs and unblocks, its PR, then its agent and the session that built it, each with a chip that opens it in Great Scott">
</picture></p>

### Orbit

Orbit is an Easter egg. It's off until `"serve": { "orbit": true }` is in the config, and then **God's-eye | Orbit** appears beside **Keys | Titles**.

In **Orbit**, shipping is the sun. Wave 1 is the outermost ring and each later wave a ring closer in, so work falls inward as its blockers land. Each group has a sector of the chart, as wide as the group is crowded.

A ticket is a planet, as big as its points and coloured by its state:

| Planet | Means |
|---|---|
| an outline | still blocked |
| with a ring | at a station |
| eclipsed by a dark disc | held |
| a pale disc | done |
| a comet beyond the outer ring, its tail toward the ticket it holds up | a blocker outside the factory |

- **The critical path** is a gold spiral into the sun.
- **Hovering and tapping** light the same links and open the same things as in god's-eye. A ring's numeral lists its wave.
- **The rings drift slowly.** They stop while a ticket is under the pointer or selected. **Pause drift** stops them, and they never move when the device asks for reduced motion.
- **Big charts.** A chart of more than 14 tickets names a planet by its number alone when every ticket is in one project, and shows a title only for the ticket that is lit.

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/orbit-dark.png">
  <img src="../assets/readme/orbit-light.png" width="800" alt="The orbit chart: rings for waves around a sun, tickets as planets, the critical path as a gold spiral into the sun, and a key to the chart">
</picture></p>

### On a phone

A window narrower than 700px or shorter than 500px, like a phone, gets a board instead: a column per wave, each card saying whose move it is and why.

### Getting there

- **From Your moves.** A need whose ticket is in a factory carries a chip that opens it there.
- **By address.** The address says where you are, so it can be linked to and survives a reload:

| Address | Opens |
|---|---|
| `#factory` | the list of factories |
| `#factory=Checkout%20v2` | one factory |
| `#factory=Checkout%20v2&ticket=CHK-7` | one ticket's view (on the board, its card) |

## If something's wrong

| Symptom | Why, and what to do |
|---|---|
| **No QR code** | It's listening on `127.0.0.1`, which a tablet can't reach. Set `serve.host` as in [Set up a tablet](../README.md#set-up-a-tablet-once). |
| **`tailscale: Serve is not enabled on your tailnet`** | Open the link it prints, or do step 1 of the setup. It starts by itself once enabled. |
| **The `ts.net` page won't load on the computer itself** | Normal. Tailscale serves HTTPS to your other devices, and the computer may not resolve or reach its own `ts.net` name. Use the **On this computer** link instead. |
| **Safari says the connection isn't verified**, or `work serve` warns about the HTTPS certificate | Tailscale couldn't get the certificate from Let's Encrypt. A VPN that handles your DNS (often a work VPN) can stop Tailscale's lookups. Disconnect it for a minute and restart `work serve`; once issued, the certificate works with the VPN back on. It lasts 90 days and Tailscale renews it in the last month, so `work serve` warns when it's under 30 days. |
| **No ☀ (the screen sleeps)** | The page is on plain `http`, or the tablet is in Low Power Mode. |
| **Changed the host or machine name** | The address changed, so scan the new QR code and add it to the Home Screen again (delete the old icon). |

## Security

Anyone with the token can open things on your computer and type into your agents' terminals, so:

- **It listens on `127.0.0.1` unless you choose a host.** Use a private network such as [Tailscale](https://tailscale.com) (encrypted, nothing exposed to the internet); don't bind it to a public interface.
- **Every API call needs the token** (`~/.config/work/serve-token`, owner-only; delete it to issue a new one).
- **The page sends actions, never commands:** `go` on an item, a key from a fixed list (no Cmd shortcuts), or printable text into an agent session the Claude Code hook recorded.
- **Typing only reaches a live agent.** Right before every key or reply, `work` checks that the agent (`claude` by default; cmux option `agentProcesses`) is the foreground process in that tab. If the agent has exited, the tab is just a shell where text would run as a command, so it refuses and sends nothing.
- **No shell shortcut.** A reply starting with `!` is refused, because Claude Code runs it as a shell command without review.
- **The token is as powerful as your terminal.** Even with those checks, whoever holds it can ask your agents to do anything they're allowed to do. Keep it on Tailscale, and delete `~/.config/work/serve-token` if it ever leaks.
