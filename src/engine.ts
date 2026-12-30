import type { CiState, MyPrStatus, Need, NeedKind, PrComment, PullRequest, RawInputs, Session, Stage, WorkItem, Worktree } from "./types";

export function keyFor(branch: string, pattern: RegExp): { key: string; kind: "ticket" | "adhoc" } {
  const m = branch.match(pattern);
  return m?.[1] ? { key: m[1], kind: "ticket" } : { key: branch, kind: "adhoc" };
}

export function deriveStage(item: Pick<WorkItem, "prs" | "worktrees">): Stage {
  const { prs, worktrees } = item;
  if (prs.length > 0) {
    if (prs.some((p) => p.reviewDecision === "CHANGES_REQUESTED")) return "changes-requested";
    if (prs.every((p) => p.reviewDecision === "APPROVED")) return "approved";
    if (prs.some((p) => !p.draft)) return "in-review";
    return "pr-draft";
  }
  return worktrees.length > 0 ? "building" : "ready";
}

function workspaceTarget(item: WorkItem): Need["target"] | null {
  const s = item.sessions[0];
  return s ? { type: "workspace", ref: s.workspaceRef, cwd: s.cwd, surface: s.surfaceId, ...(s.app ? { url: s.app.url } : {}) } : null;
}

function ticketLink(key: string, kind: "ticket" | "adhoc", item: WorkItem | undefined, browseUrl?: string): string | undefined {
  if (item?.ticket) return item.ticket.url;
  return kind === "ticket" && browseUrl ? `${browseUrl.replace(/\/$/, "")}/${key}` : undefined;
}

/**
 * Whose move is it? A request for changes that is newer than the last commit
 * means the author still has to act. Once the author pushes, the move is the reviewers'.
 */
export function blockingChanges(pr: PullRequest): string[] {
  const last = pr.lastCommitAt ? Date.parse(pr.lastCommitAt) : 0;
  return pr.reviews
    .filter((r) => r.state === "CHANGES_REQUESTED" && Date.parse(r.submittedAt) > last)
    .map((r) => r.author);
}

const failing = (pr: PullRequest) => pr.ci === "FAILURE" || pr.ci === "ERROR";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Why the code host won't merge it yet, by its own merge state; undefined when it would (or the host doesn't say). */
function hostHolds(pr: PullRequest): string | undefined {
  switch (pr.mergeState) {
    case undefined: case "CLEAN": case "HAS_HOOKS": return undefined;
    case "BLOCKED": return pr.openThreads ? `${plural(pr.openThreads, "comment")} to resolve` : "blocked by a required check";
    case "DIRTY": return "has merge conflicts";
    case "BEHIND": return "behind its base branch";
    case "UNKNOWN": return "GitHub is still checking if it can merge";
    default: return `can't merge yet (${pr.mergeState.toLowerCase()})`;
  }
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

/**
 * The talk on my PR, from its comments: my latest move (a push, or a reply if that came later), and each other
 * person who commented, at their latest comment, oldest first: unanswered if that came after my move, else answered.
 * Bots don't count, nor a comment its writer has since followed with an approval or change request: the review rules
 * answer those.
 */
function talk(pr: PullRequest): { move: { at: string | null; by: "push" | "reply" }; unanswered: PrComment[]; answered: PrComment[] } {
  const comments = pr.comments ?? [];
  const reply = comments.filter((c) => c.author === pr.author).map((c) => c.at).sort((a, b) => ms(a) - ms(b)).at(-1);
  const move = reply && ms(reply) > ms(pr.lastCommitAt) ? { at: reply, by: "reply" as const } : { at: pr.lastCommitAt, by: "push" as const };
  const latest = new Map<string, string>();
  for (const c of comments) {
    if (c.bot || c.author === pr.author) continue;
    const opinion = pr.reviews.find((r) => r.author === c.author);
    if (opinion && ms(opinion.submittedAt) >= ms(c.at)) continue;
    if (ms(c.at) > ms(latest.get(c.author))) latest.set(c.author, c.at);
  }
  const people = [...latest].map(([author, at]) => ({ author, at })).sort((a, b) => ms(a.at) - ms(b.at));
  const after = (p: PrComment) => ms(p.at) > ms(move.at);
  return { move, unanswered: people.filter(after), answered: people.filter((p) => !after(p)) };
}

const retargetStatus = (pr: PullRequest) => `#${pr.belowMerged} below it merged · retarget to ${pr.defaultBranch}`;

/** One-line status of my own PR and whose move it is. */
export function myPrStatus(itemKey: string, pr: PullRequest): MyPrStatus {
  const base = { itemKey, pr };
  const ci = failing(pr) ? " · CI failing" : pr.ci === "PENDING" ? " · CI running" : "";
  const blockers = blockingChanges(pr);
  const who = (names: string[]) => (names.length ? names.join(", ") : "nobody");
  // Queued, GitHub merges it once the queue's checks pass: nothing left to do, and nothing to merge again.
  if (pr.inMergeQueue) return { ...base, status: "in the merge queue", waitingOn: "reviewers", since: null };
  // Stacked on a PR that has merged: whatever GitHub says, merging it would land it on that PR's finished branch.
  if (pr.belowMerged) return { ...base, status: retargetStatus(pr), waitingOn: "me", since: null };
  if (pr.draft) return { ...base, status: `draft${ci}`, waitingOn: "me", since: null };
  if (blockers.length) return { ...base, status: `changes requested by ${who(blockers)}${ci}`, waitingOn: "me", since: null };
  if (pr.reviewDecision === "APPROVED") {
    const done = { ...base, waitingOn: "me" as const, since: null };
    if (failing(pr)) return { ...done, status: "approved · CI failing" };
    if (pr.ci !== "SUCCESS" && pr.ci !== null) return { ...done, status: "approved · CI running" };
    // Merging a PR in a stack also merges every open PR below it, which may not be yours or ready; into the
    // default branch, there's nothing below.
    if (pr.defaultBranch && pr.base && pr.base !== pr.defaultBranch) return { ...done, status: `approved · merges into ${pr.base}, not ${pr.defaultBranch}` };
    const held = hostHolds(pr);
    if (held) return { ...done, status: `approved · ${held}` };
    return { ...done, status: "approved, ready to merge", ready: true };
  }
  if (failing(pr)) return { ...base, status: `CI failing, fix before review`, waitingOn: "me", since: null };
  // Someone commented since my last push or reply: they're waiting on my answer.
  const { move, unanswered, answered } = talk(pr);
  if (unanswered.length) {
    return { ...base, status: `${who(unanswered.map((p) => p.author))} commented, reply${ci}`, waitingOn: "me", since: unanswered[0]!.at };
  }
  // I answered, and nobody is asked to review nor has approved or asked for changes: the move is theirs who commented.
  if (answered.length && pr.requestedReviewers.length === 0 && !pr.reviews.some((r) => !r.bot)) {
    return { ...base, status: `waiting on ${who(answered.map((p) => p.author))} after your ${move.by}${ci}`, waitingOn: "reviewers", since: move.at };
  }
  const reviewed = pr.reviews.map((r) => r.submittedAt).sort().at(-1);
  const since = [pr.lastCommitAt, reviewed].filter(Boolean).sort().at(-1) ?? null;
  if (pr.requestedReviewers.length === 0 && pr.reviews.length === 0) {
    return { ...base, status: "no reviewer assigned", waitingOn: "me", since };
  }
  const reRequested = pr.reviewDecision === "CHANGES_REQUESTED";
  const pending = pr.requestedReviewers.length ? pr.requestedReviewers : pr.reviews.map((r) => r.author);
  return {
    ...base,
    status: `${reRequested ? "re-review" : "review"} pending from ${who(pending)}${ci}`,
    waitingOn: "reviewers",
    since,
  };
}

const TEAM_ONLY_PRIORITY = 4.5;

/**
 * Whose move is a PR someone asked me to review, and does my review still matter?
 * GitHub's reviewDecision can't say: one outstanding change request hides every approval.
 */
export function reviewRequestNeed(
  pr: PullRequest,
  viewer: string | undefined,
  required: number,
): { kind: NeedKind; priority: number; detail: string } {
  const lastCommit = pr.lastCommitAt ? Date.parse(pr.lastCommitAt) : 0;
  const blockers = blockingChanges(pr);
  const mine = viewer ? pr.reviews.find((r) => r.author === viewer) : undefined;
  const others = pr.reviews.filter((r) => r.author !== viewer);
  const approvals = others.filter((r) => r.state === "APPROVED");
  const addressed = others.filter((r) => r.state === "CHANGES_REQUESTED" && !blockers.includes(r.author)).map((r) => r.author);
  const viaTeam = !!viewer && !pr.requestedReviewers.includes(viewer);
  const team = pr.requestedReviewers.filter((r) => r.startsWith("@")).join(", ");
  const asReview = (detail: string) =>
    viaTeam
      ? { kind: "review" as const, priority: TEAM_ONLY_PRIORITY, detail: [detail, `via ${team || "a team"}`].filter(Boolean).join(", ") }
      : { kind: "review" as const, priority: 1, detail };

  // D: someone's change request is newer than the last commit: the author's move.
  if (blockers.length) return { kind: "review-blocked", priority: 5.6, detail: `waiting on author (changes requested by ${blockers.join(", ")})` };

  // B, C: I reviewed before and I'm asked again: a re-review that is mine.
  if (mine?.state === "CHANGES_REQUESTED") return asReview("re-review: new commits since you requested changes");
  if (mine?.state === "APPROVED") return asReview("re-review requested after your approval");

  // E, F: enough approvals already: my review is optional.
  const stale = approvals.filter((a) => Date.parse(a.submittedAt) < lastCommit).map((a) => a.author);
  const approvedBy = approvals.map((a) => (stale.includes(a.author) ? `${a.author} (before the latest commits)` : a.author));
  if (pr.reviewDecision === "APPROVED" || approvals.length >= required) {
    const by = approvedBy.length ? ` by ${approvedBy.join(", ")}` : "";
    const next = addressed.length ? ` · ${addressed.join(", ")} to re-review new commits` : "";
    return { kind: "review-approved", priority: 5.5, detail: `already approved${by}${next}` };
  }

  // H: some approvals, not enough.
  if (approvals.length) {
    const more = required - approvals.length;
    return asReview(`${more} more approval${more === 1 ? "" : "s"} needed (approved by ${approvedBy.join(", ")})`);
  }

  // G: someone's change request was addressed and nobody has approved: my approval could unblock it.
  if (addressed.length) return asReview(`new commits since ${addressed.join(", ")} requested changes`);

  // A: nobody has weighed in.
  return asReview("");
}

function prNeeds(item: WorkItem, pr: PullRequest, ticket: string | undefined): Need[] {
  const links = { ticket, pr: pr.url };
  const label = `${pr.repo.split("/")[1]} #${pr.number}`;
  const toPr: Need["target"] = { type: "url", url: pr.url };
  const out: Need[] = [];
  const blockers = blockingChanges(pr);
  if (blockers.length > 0) {
    // Only bots asking for changes gets its own kind, so it can have its own playbook.
    const bots = new Set(pr.reviews.filter((r) => r.bot).map((r) => r.author));
    const kind = blockers.every((b) => bots.has(b)) ? "bot-changes" : "changes";
    out.push({ kind, priority: 2, itemKey: item.key, summary: item.title, detail: `${label} changes requested by ${blockers.join(", ")}`, links, target: workspaceTarget(item) ?? toPr });
  }
  // A queued PR's CI belongs to the queue now: if it fails, GitHub takes the PR out and this shows again.
  if ((pr.ci === "FAILURE" || pr.ci === "ERROR") && !pr.inMergeQueue) {
    out.push({ kind: "ci", priority: 3, itemKey: item.key, summary: item.title, detail: `${label} CI failing`, links, target: workspaceTarget(item) ?? toPr });
  }
  // A queued PR is the queue's to merge; one stacked on a merged PR is retargeted first, which changes what conflicts.
  if (pr.mergeState === "DIRTY" && !pr.inMergeQueue && !pr.belowMerged) {
    out.push({ kind: "conflicts", priority: 2, itemKey: item.key, summary: item.title, detail: `${label} has merge conflicts with ${pr.base ?? "its base"}`, links, target: workspaceTarget(item) ?? toPr });
  }
  if (pr.belowMerged) {
    out.push({ kind: "retarget", priority: 2, itemKey: item.key, summary: item.title, detail: `${label} ${retargetStatus(pr)}`, links, target: toPr });
  }
  if (pr.reviewDecision === "APPROVED" && (pr.ci === "SUCCESS" || pr.ci === null) && !hostHolds(pr) && !pr.inMergeQueue && !pr.belowMerged) {
    out.push({ kind: "merge", priority: 5, itemKey: item.key, summary: item.title, detail: `${label} approved, green`, links, target: toPr });
  }
  return out;
}

function ownerOf(session: Session, items: WorkItem[]): WorkItem | undefined {
  if (session.itemKey) {
    const linked = items.find((i) => i.key === session.itemKey);
    if (linked) return linked;
  }
  let best: { item: WorkItem; len: number } | undefined;
  for (const item of items) {
    for (const wt of item.worktrees) {
      if ((session.cwd === wt.path || session.cwd.startsWith(wt.path + "/")) && wt.path.length > (best?.len ?? 0)) {
        best = { item, len: wt.path.length };
      }
    }
  }
  return best?.item;
}

/**
 * The item of the PR a worktree is working on, when its branch says nothing (an app's generated name, like
 * "user/f3lm5"): the PR whose head commit is in its latest commits, nearest first. A worktree ahead of its PR by
 * unpushed commits still matches.
 */
function prOfCommits(wt: Worktree, prs: PullRequest[], pattern: RegExp): { key: string; kind: "ticket" | "adhoc" } | undefined {
  const commits = wt.commits ?? [];
  let best: { pr: PullRequest; at: number } | undefined;
  for (const pr of prs) {
    const at = pr.head ? commits.indexOf(pr.head) : -1;
    if (at >= 0 && at < (best?.at ?? Infinity)) best = { pr, at };
  }
  return best && keyFor(best.pr.branch, pattern);
}

export function buildSnapshot(raw: RawInputs): { items: WorkItem[]; needs: Need[]; myPrs: MyPrStatus[] } {
  const items = new Map<string, WorkItem>();
  const get = (key: string, kind: "ticket" | "adhoc") => {
    let item = items.get(key);
    if (!item) {
      item = { key, kind, title: key, ticket: null, worktrees: [], prs: [], sessions: [], stage: "unknown" };
      items.set(key, item);
    }
    return item;
  };

  for (const t of raw.tickets) get(t.key, "ticket").ticket = t;
  for (const wt of raw.worktrees) {
    const own = keyFor(wt.branch, raw.keyPattern);
    const { key, kind } = own.kind === "adhoc" ? (prOfCommits(wt, raw.myPrs, raw.keyPattern) ?? own) : own;
    get(key, kind).worktrees.push(wt);
  }
  for (const pr of raw.myPrs) {
    const { key, kind } = keyFor(pr.branch, raw.keyPattern);
    const item = get(key, kind);
    item.prs.push(pr);
  }

  const all = [...items.values()];
  const needs: Need[] = [];
  for (const item of all) {
    item.title = item.ticket?.title ?? item.prs[0]?.title ?? item.key;
    item.stage = deriveStage(item);
  }
  for (const s of raw.sessions) {
    const owner = ownerOf(s, all);
    owner?.sessions.push(s);
    if (s.waiting) {
      needs.push({
        kind: "agent", priority: 4, itemKey: owner?.key ?? s.itemKey ?? s.title,
        summary: owner?.title ?? s.title, detail: s.question ? `asks: ${s.question}` : "agent waiting on your input",
        links: { ticket: owner ? ticketLink(owner.key, owner.kind, owner, raw.browseUrl) : undefined },
        target: { type: "workspace", ref: s.workspaceRef, cwd: s.cwd, surface: s.surfaceId, ...(s.app ? { url: s.app.url } : {}) },
      });
    }
  }

  for (const item of all) {
    const ticket = ticketLink(item.key, item.kind, item, raw.browseUrl);
    for (const pr of item.prs) needs.push(...prNeeds(item, pr, ticket));

    const last = Math.max(0, ...item.worktrees.map((w) => w.lastCommitAt ?? 0));
    const inProgress = item.ticket?.statusCategory === "indeterminate";
    if (item.stage === "building" && inProgress && last > 0 && raw.now - last > raw.staleAfterMs) {
      const days = Math.floor((raw.now - last) / 86_400_000);
      const wt = item.worktrees[0]!;
      needs.push({
        kind: "stale", priority: 6, itemKey: item.key, summary: item.title,
        detail: `no commits for ${days}d, still In Progress`,
        links: { ticket },
        target: workspaceTarget(item) ?? { type: "worktree", path: wt.path, name: item.key },
      });
    }
  }

  for (const pr of raw.reviewRequests) {
    const { key, kind: keyKind } = keyFor(pr.branch, raw.keyPattern);
    const label = `${pr.repo.split("/")[1]} #${pr.number} by ${pr.author}`;
    const r = reviewRequestNeed(pr, raw.viewer, raw.requiredApprovals?.(pr.repo) ?? 1);
    needs.push({
      kind: r.kind, priority: r.priority, itemKey: key, summary: pr.title, detail: r.detail ? `${label}, ${r.detail}` : label,
      links: { ticket: ticketLink(key, keyKind, items.get(key), raw.browseUrl), pr: pr.url },
      target: { type: "url", url: pr.url },
    });
  }

  needs.sort((a, b) => a.priority - b.priority || a.itemKey.localeCompare(b.itemKey));
  const myPrs = groupStacks(all.flatMap((i) => i.prs.map((pr) => myPrStatus(i.key, pr))));
  return { items: all, needs, myPrs };
}

/**
 * Why not to merge a PR, checked against its state on the code host just before merging; undefined means go ahead.
 * No CI result passes only when its base branch has none either: otherwise its checks just haven't started.
 */
export function mergeBlocker(pr: PullRequest, baseCi: CiState): string | undefined {
  const s = myPrStatus("", pr);
  if (!s.ready) return pr.ci === "PENDING" || pr.ci === "EXPECTED" ? "CI is still running" : s.status;
  if (pr.ci === null && baseCi !== null) return "its checks haven't reported yet";
  return undefined;
}

/** Ready to merge first, then your move, then the longest wait, and anything in the merge queue last. */
const prOrder = (a: MyPrStatus, b: MyPrStatus) =>
  !!a.pr.inMergeQueue !== !!b.pr.inMergeQueue ? (a.pr.inMergeQueue ? 1 : -1) : !!a.ready !== !!b.ready ? (a.ready ? -1 : 1) : a.waitingOn !== b.waitingOn ? (a.waitingOn === "me" ? -1 : 1) : (a.since ?? "").localeCompare(b.since ?? "");

/**
 * Orders your PRs with each stack kept together: a PR whose base is another of your PRs' branches (same
 * repo) sits right under it, bottom of the stack first. A stack takes the place of its most urgent PR.
 */
export function groupStacks(all: MyPrStatus[]): MyPrStatus[] {
  // A PR stacked on another of yours would merge into that one's branch, so only the bottom of a stack is ready.
  const heads = new Set(all.map((p) => `${p.pr.repo}:${p.pr.branch}`));
  const stacked = (p: MyPrStatus) => !!p.pr.base && p.pr.base !== p.pr.branch && heads.has(`${p.pr.repo}:${p.pr.base}`);
  const prs = all.map((p) => {
    if (!p.ready || !stacked(p)) return p;
    const { ready: _, ...rest } = p;
    return rest;
  });
  const byHead = new Map(prs.map((p) => [`${p.pr.repo}:${p.pr.branch}`, p]));
  const parentOf = (p: MyPrStatus) => {
    const parent = p.pr.base ? byHead.get(`${p.pr.repo}:${p.pr.base}`) : undefined;
    return parent === p ? undefined : parent;
  };
  const children = new Map<MyPrStatus, MyPrStatus[]>();
  for (const p of prs) {
    const parent = parentOf(p);
    if (parent) children.set(parent, [...(children.get(parent) ?? []), p]);
  }
  const seen = new Set<MyPrStatus>();
  const walk = (p: MyPrStatus, depth: number, out: { p: MyPrStatus; depth: number }[]) => {
    if (seen.has(p)) return; // a cycle of bases: show each PR once
    seen.add(p);
    out.push({ p, depth });
    for (const c of (children.get(p) ?? []).sort(prOrder)) walk(c, depth + 1, out);
  };
  // Roots are PRs with no parent among yours; anything left over sits in a cycle and starts its own group.
  const groups: { p: MyPrStatus; depth: number }[][] = [];
  for (const p of [...prs.filter((p) => !parentOf(p)), ...prs]) {
    if (seen.has(p)) continue;
    const g: { p: MyPrStatus; depth: number }[] = [];
    walk(p, 0, g);
    groups.push(g);
  }
  const lead = (g: { p: MyPrStatus }[]) => g.map((x) => x.p).sort(prOrder)[0]!;
  return groups
    .sort((a, b) => prOrder(lead(a), lead(b)))
    .flatMap((g) => g.map(({ p, depth }) => {
      if (g.length < 2) return p;
      const on = depth > 0 ? parentOf(p)?.pr.number : undefined;
      return { ...p, stack: { ...(on ? { on } : {}), depth, size: g.length } };
    }));
}
