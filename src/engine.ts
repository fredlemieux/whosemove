import type { MyPrStatus, Need, PullRequest, RawInputs, Session, Stage, WorkItem } from "./types";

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
  return s ? { type: "workspace", ref: s.workspaceRef, cwd: s.cwd } : null;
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

/** One-line status of my own PR and whose move it is. */
export function myPrStatus(itemKey: string, pr: PullRequest): MyPrStatus {
  const base = { itemKey, pr };
  const ci = failing(pr) ? " · CI failing" : pr.ci === "PENDING" ? " · CI running" : "";
  const blockers = blockingChanges(pr);
  const who = (names: string[]) => (names.length ? names.join(", ") : "nobody");
  if (pr.draft) return { ...base, status: `draft${ci}`, waitingOn: "me", since: null };
  if (blockers.length) return { ...base, status: `changes requested by ${who(blockers)}${ci}`, waitingOn: "me", since: null };
  if (pr.reviewDecision === "APPROVED") {
    return { ...base, status: failing(pr) ? "approved · CI failing" : "approved, ready to merge", waitingOn: "me", since: null };
  }
  if (failing(pr)) return { ...base, status: `CI failing, fix before review`, waitingOn: "me", since: null };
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

function prNeeds(item: WorkItem, pr: PullRequest, ticket: string | undefined): Need[] {
  const links = { ticket, pr: pr.url };
  const label = `${pr.repo.split("/")[1]} #${pr.number}`;
  const toPr: Need["target"] = { type: "url", url: pr.url };
  const out: Need[] = [];
  const blockers = blockingChanges(pr);
  if (blockers.length > 0) {
    out.push({ kind: "changes", priority: 2, itemKey: item.key, summary: item.title, detail: `${label} changes requested by ${blockers.join(", ")}`, links, target: workspaceTarget(item) ?? toPr });
  }
  if (pr.ci === "FAILURE" || pr.ci === "ERROR") {
    out.push({ kind: "ci", priority: 3, itemKey: item.key, summary: item.title, detail: `${label} CI failing`, links, target: workspaceTarget(item) ?? toPr });
  }
  if (pr.reviewDecision === "APPROVED" && (pr.ci === "SUCCESS" || pr.ci === null)) {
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
    const { key, kind } = keyFor(wt.branch, raw.keyPattern);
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
        target: { type: "workspace", ref: s.workspaceRef, cwd: s.cwd },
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
    const blockers = blockingChanges(pr);
    const reRequested = pr.reviewDecision === "CHANGES_REQUESTED" && blockers.length === 0;
    const [kind, priority, detail]: [Need["kind"], number, string] =
      blockers.length > 0 ? ["review-blocked", 5.6, `${label}, waiting on author (changes requested by ${blockers.join(", ")})`]
      : pr.reviewDecision === "APPROVED" ? ["review-approved", 5.5, `${label}, already approved`]
      : reRequested ? ["review", 1, `${label}, re-review: new commits since changes requested`]
      : ["review", 1, label];
    needs.push({
      kind, priority, itemKey: key, summary: pr.title, detail,
      links: { ticket: ticketLink(key, keyKind, items.get(key), raw.browseUrl), pr: pr.url },
      target: { type: "url", url: pr.url },
    });
  }

  needs.sort((a, b) => a.priority - b.priority || a.itemKey.localeCompare(b.itemKey));
  const myPrs = all
    .flatMap((i) => i.prs.map((pr) => myPrStatus(i.key, pr)))
    .sort((a, b) =>
      a.waitingOn !== b.waitingOn ? (a.waitingOn === "me" ? -1 : 1)
      : (a.since ?? "").localeCompare(b.since ?? ""));
  return { items: all, needs, myPrs };
}
