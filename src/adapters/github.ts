import type { CiState, PrComment, PullRequest, ReviewDecision } from "../types";
import { run } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost, MergeOutcome } from "./types";

/** Each check's own result, read only to leave some out (ignoreChecks): it slows the search. */
const CONTEXTS = `contexts(first:100){totalCount nodes{... on CheckRun{name status conclusion startedAt} ... on StatusContext{context state}}}`;

/** As CONTEXTS, with each run's workflow and event: it slows the query further, so it is asked only of commits that need it. */
const RUNS = `contexts(first:100){totalCount nodes{... on CheckRun{name status conclusion startedAt checkSuite{workflowRun{event workflow{name}}}} ... on StatusContext{context state}}}`;

const prFields = (checks: boolean) => `
  number title url isDraft headRefName baseRefName updatedAt reviewDecision mergeStateStatus isInMergeQueue
  author{login} repository{nameWithOwner defaultBranchRef{name}}
  commits(last:1){nodes{commit{id oid committedDate statusCheckRollup{state ${checks ? CONTEXTS : ""}}}}}
  latestOpinionatedReviews(first:20){nodes{author{__typename login} state submittedAt}}
  latestReviews(first:20){nodes{author{__typename login} state submittedAt}}
  reviews(last:20){nodes{author{__typename login} state submittedAt}}
  comments(last:20){nodes{author{__typename login} createdAt}}
  reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{slug} ... on Bot{login}}}}
  reviewThreads(first:100){nodes{isResolved}}
  baseRef{open:associatedPullRequests(states:OPEN){totalCount} merged:associatedPullRequests(states:MERGED,last:1){nodes{number}}}`;

const query = (checks: boolean) => `query($q:String!){viewer{login} search(query:$q,type:ISSUE,first:100){nodes{... on PullRequest{${prFields(checks)}}}}}`;

/**
 * One PR as it is now, the CI state of the branch it merges into (null there means the repo runs no CI), and
 * whether that branch has a merge queue.
 */
const one = (checks: boolean) => `query($owner:String!,$name:String!,$number:Int!,$base:String!,$branch:String!){repository(owner:$owner,name:$name){
  pullRequest(number:$number){${prFields(checks)}}
  ref(qualifiedName:$base){target{... on Commit{statusCheckRollup{state}}}}
  mergeQueue(branch:$branch){url}
}}`;

/** A check's own state, in the rollup's terms: SUCCESS, FAILURE, ERROR, PENDING or EXPECTED. */
function checkState(c: any): CiState {
  if (c.context !== undefined) return c.state; // a commit status: already in those terms
  if (c.status !== "COMPLETED") return "PENDING";
  return ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion) ? "SUCCESS" : "FAILURE";
}

/**
 * Each check's latest run. A check can run more than once on one commit, e.g. a workflow that reruns when the PR
 * description is edited; only its latest run counts. GitHub's rollup state counts them all. A check is its name,
 * workflow and event, as `gh pr checks` groups them, so same-named jobs in two workflows stay apart. Unlike gh, a run
 * that hasn't started yet is the newest: a queued rerun replaces the failure it reruns. Commit statuses are kept as
 * they are.
 */
function latestRuns(nodes: any[]): any[] {
  const started = (c: any) => c.startedAt ?? "~";
  const check = (c: any) => {
    const run = c.checkSuite?.workflowRun;
    return `${c.name}/${run?.workflow?.name ?? ""}/${run?.event ?? ""}`;
  };
  const statuses: any[] = [];
  const latest = new Map<string, any>();
  for (const c of nodes) {
    if (c.context !== undefined) statuses.push(c);
    else if (!latest.has(check(c)) || started(c) >= started(latest.get(check(c)))) latest.set(check(c), c);
  }
  return [...statuses, ...latest.values()];
}

/**
 * A commit's CI state: each check's latest run, without the checks named in `ignore`, e.g. a gate that fails until the
 * PR is approved, which says nothing about the code. Worst wins: failure, then pending. GitHub's rollup state stands
 * when no run was left out.
 */
export function ciState(rollup: any, ignore: string[]): CiState {
  if (!rollup) return null;
  const nodes = (rollup.contexts?.nodes ?? []) as any[];
  const counted = latestRuns(nodes).filter((c) => !ignore.includes(c.name ?? c.context));
  if (counted.length === nodes.length || rollup.contexts?.totalCount > nodes.length) return rollup.state; // all counted, or some unseen
  const states = counted.map(checkState);
  for (const s of ["ERROR", "FAILURE", "PENDING", "EXPECTED"] as const) if (states.includes(s)) return s;
  return "SUCCESS";
}

/**
 * Whether a commit's CI state needs each run's workflow and event. Only a red rollup can be stale, as GitHub's rollup
 * counts older runs too. Without each check's result, every red rollup needs them. With them, a red rollup needs them
 * when a counted check name is seen twice and one of its runs isn't green: if they all are, grouping can't change the
 * state. A commit with more than 100 runs keeps GitHub's rollup state, so it needs nothing.
 */
export function needsRuns(rollup: any, ignore: string[]): boolean {
  if (!rollup || !["FAILURE", "ERROR"].includes(rollup.state)) return false;
  if (!rollup.contexts) return true;
  if (rollup.contexts.totalCount > rollup.contexts.nodes.length) return false;
  const runs = (rollup.contexts.nodes as any[]).filter((c) => c.context === undefined && !ignore.includes(c.name));
  return runs.some((c) => checkState(c) !== "SUCCESS" && runs.filter((r) => r.name === c.name).length > 1);
}

/**
 * Fills in each run's workflow and event on the head commits that need them, in one query, by replacing each such
 * commit's statusCheckRollup in `prs`. If that query fails, or leaves a commit out, those commits keep only GitHub's
 * rollup state: a stale red is better than no PRs, and runs without their workflow can't be grouped safely.
 */
export async function withRuns(prs: any[], ignore: string[], api: (query: string) => Promise<string>): Promise<void> {
  const heads = prs.map((n) => n.commits.nodes[0]?.commit).filter((c) => c?.id && needsRuns(c.statusCheckRollup, ignore));
  if (!heads.length) return;
  const ids = JSON.stringify(heads.map((c) => c.id));
  let found: any[];
  try {
    found = JSON.parse(await api(`query{nodes(ids:${ids}){... on Commit{id statusCheckRollup{state ${RUNS}}}}}`)).data.nodes;
  } catch (e) {
    console.error(`work: couldn't read check runs, so CI shows GitHub's rollup: ${(e as Error).message}`);
    for (const c of heads) c.statusCheckRollup = { state: c.statusCheckRollup.state };
    return;
  }
  const rollups = new Map(found.filter(Boolean).map((c) => [c.id, c.statusCheckRollup]));
  for (const c of heads) c.statusCheckRollup = rollups.get(c.id) ?? { state: c.statusCheckRollup.state };
}

const graphql = (env?: AdapterContext["env"]) => (query: string) =>
  run(["gh", "api", "graphql", "-f", `query=${query}`], { env, timeoutMs: 30_000 });

async function search(q: string, ignore: string[], env?: AdapterContext["env"]): Promise<{ viewer?: string; prs: PullRequest[] }> {
  const out = await run(["gh", "api", "graphql", "-f", `q=${q}`, "-f", `query=${query(ignore.length > 0)}`], { env });
  const data = JSON.parse(out).data;
  const prs = (data.search.nodes as any[]).filter((n) => n?.number);
  await withRuns(prs, ignore, graphql(env));
  return { viewer: data.viewer?.login, prs: prs.map((n) => toPr(n, ignore)) };
}

/**
 * GitHub leaves reviewDecision empty when no rule requires an approval, as in a repo that gates merges with a check
 * instead. Then the latest reviews decide, as GitHub's own merge box does: a person's open change request, else a
 * person's approval. Bots don't decide it; a bot's change request still shows as a blocker.
 */
export function decisionOf(reviews: PullRequest["reviews"]): ReviewDecision {
  const people = reviews.filter((r) => !r.bot);
  if (people.some((r) => r.state === "CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  if (people.some((r) => r.state === "APPROVED")) return "APPROVED";
  return null;
}

/** The PR below, when it merged and no open PR comes from the branch this one is still based on. */
function belowMerged(n: any): number | undefined {
  const base = n.baseRefName;
  if (!base || !n.repository.defaultBranchRef?.name || base === n.repository.defaultBranchRef.name) return undefined;
  if (n.baseRef?.open?.totalCount !== 0) return undefined;
  return n.baseRef.merged?.nodes?.[0]?.number ?? undefined;
}

const isBot = (author: any) => author?.__typename === "Bot";

const comment = (author: any, at: string): PrComment => ({ author: author?.login ?? "", at, ...(isBot(author) && { bot: true }) });

/**
 * Who last commented and when: comment-only reviews, from each reviewer's latest (which leaves out the author's own)
 * and the latest few (where the author's replies in threads are), and the latest few conversation comments. An
 * approval or change request is a review, not a comment. Undefined when GitHub wasn't asked.
 */
function commentsOf(n: any): PrComment[] | undefined {
  if (!n.latestReviews && !n.reviews && !n.comments) return undefined;
  const reviews = [...(n.latestReviews?.nodes ?? []), ...(n.reviews?.nodes ?? [])].filter((r: any) => r.state === "COMMENTED");
  const said: PrComment[] = [
    ...reviews.map((r: any) => comment(r.author, r.submittedAt)),
    ...(n.comments?.nodes ?? []).map((c: any) => comment(c.author, c.createdAt)),
  ];
  // The same review can be both a reviewer's latest and among the latest few.
  const once = new Map(said.filter((c) => c.author).map((c) => [`${c.author} ${c.at}`, c]));
  return [...once.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function toPr(n: any, ignore: string[] = []): PullRequest {
  const reviews: PullRequest["reviews"] = (n.latestOpinionatedReviews?.nodes ?? []).map((r: any) => ({
    author: r.author?.login ?? "", state: r.state, submittedAt: r.submittedAt, bot: isBot(r.author),
  }));
  const comments = commentsOf(n);
  return {
      repo: n.repository.nameWithOwner,
      number: n.number,
      title: n.title,
      url: n.url,
      branch: n.headRefName,
      ...(n.baseRefName ? { base: n.baseRefName } : {}),
      draft: n.isDraft,
      reviewDecision: n.reviewDecision || decisionOf(reviews),
      ...(n.commits.nodes[0]?.commit.oid ? { head: n.commits.nodes[0].commit.oid } : {}),
      ci: ciState(n.commits.nodes[0]?.commit.statusCheckRollup, ignore),
      updatedAt: n.updatedAt,
      author: n.author?.login ?? "",
      reviews,
      lastCommitAt: n.commits.nodes[0]?.commit.committedDate ?? null,
      requestedReviewers: (n.reviewRequests?.nodes ?? [])
        .map((r: any) => r.requestedReviewer?.login ?? (r.requestedReviewer?.slug ? `@${r.requestedReviewer.slug}` : ""))
        .filter(Boolean),
    ...(n.mergeStateStatus ? { mergeState: n.mergeStateStatus } : {}),
    ...(n.repository.defaultBranchRef?.name ? { defaultBranch: n.repository.defaultBranchRef.name } : {}),
    ...(n.isInMergeQueue ? { inMergeQueue: true } : {}),
    ...(belowMerged(n) ? { belowMerged: belowMerged(n) } : {}),
    ...(n.reviewThreads ? { openThreads: n.reviewThreads.nodes.filter((t: any) => !t.isResolved).length } : {}),
    ...(comments ? { comments } : {}),
  };
}

async function latest(pr: PullRequest, ignore: string[], env?: AdapterContext["env"]): Promise<{ pr: PullRequest; head: string; baseCi: CiState }> {
  const [owner, name] = pr.repo.split("/");
  const out = await run([
    "gh", "api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${pr.number}`,
    "-f", `base=refs/heads/${pr.base ?? ""}`, "-f", `branch=${pr.base ?? ""}`, "-f", `query=${one(ignore.length > 0)}`,
  ], { env, timeoutMs: 30_000 });
  const repo = JSON.parse(out).data.repository;
  const n = repo.pullRequest;
  await withRuns([n], ignore, graphql(env));
  return { pr: { ...toPr(n, ignore), mergeQueue: !!repo.mergeQueue }, head: n.commits.nodes[0]?.commit.oid ?? "", baseCi: repo.ref?.target?.statusCheckRollup?.state ?? null };
}

/**
 * `github` adapter, via the gh CLI. Options: query (extra search qualifiers, e.g. "org:acme"), ignoreChecks (names of
 * checks that don't count towards CI, e.g. a gate that fails until approval).
 * gh's own auth is used; GH_TOKEN from an envFile works too.
 */
export function githubAdapter(opts: AdapterOptions): CodeHost {
  const scope = typeof opts.query === "string" ? opts.query : "";
  const ignore = Array.isArray(opts.ignoreChecks) ? opts.ignoreChecks.filter((x): x is string => typeof x === "string") : [];
  return {
    async collect(ctx) {
      const [mine, requested] = await Promise.all([
        search(`is:pr is:open archived:false author:@me ${scope}`, ignore, ctx.env),
        search(`is:pr is:open archived:false review-requested:@me ${scope}`, ignore, ctx.env),
      ]);
      return { myPrs: mine.prs, reviewRequests: requested.prs, viewer: mine.viewer ?? requested.viewer };
    },
    latest: (pr, ctx) => latest(pr, ignore, ctx.env),
    merge: (pr, ctx, head) =>
      mergeAsync(pr, head, { api: (args) => run(["gh", "api", ...args], { env: ctx.env, timeoutMs: 30_000 }) }),
    rerunFailed: (pr, ctx, head) =>
      rerunFailed(pr, head, { api: (args) => run(["gh", "api", ...args], { env: ctx.env, timeoutMs: 30_000 }) }),
    retarget: (pr, ctx, base) =>
      retarget(pr, base, { api: (args) => run(["gh", "api", ...args], { env: ctx.env, timeoutMs: 30_000 }) }),
  };
}

/** Points a PR at another base branch. */
export async function retarget(pr: PullRequest, base: string, deps: { api(args: string[]): Promise<string> }): Promise<void> {
  await deps.api(["-X", "PATCH", `repos/${pr.repo}/pulls/${pr.number}`, "-f", `base=${base}`]);
}

/** How a GitHub Actions run ended, when it failed in a way "Re-run failed jobs" can restart. */
const RERUNNABLE = ["failure", "timed_out", "cancelled"];

/**
 * Reruns the failed jobs of each GitHub Actions workflow whose latest run on `head` failed, as "Re-run failed jobs"
 * does on GitHub. Only a workflow's latest run counts: an older one was replaced. CI from outside GitHub Actions
 * can't be rerun this way.
 */
export async function rerunFailed(pr: PullRequest, head: string, deps: { api(args: string[]): Promise<string> }): Promise<number> {
  const runs = JSON.parse(await deps.api([`repos/${pr.repo}/actions/runs?head_sha=${head}&per_page=100`])).workflow_runs as any[];
  const latest = new Map<number, any>();
  for (const r of runs) {
    const seen = latest.get(r.workflow_id);
    if (!seen || Date.parse(r.created_at) > Date.parse(seen.created_at)) latest.set(r.workflow_id, r);
  }
  const failed = [...latest.values()].filter((r) => RERUNNABLE.includes(r.conclusion));
  if (!failed.length) {
    // Say what is failing instead, e.g. a GitHub App's check that only clears on approval.
    const checks = JSON.parse(await deps.api([`repos/${pr.repo}/commits/${head}/check-runs?filter=latest&per_page=100`])).check_runs as any[];
    const others = checks.filter((c) => RERUNNABLE.includes(c.conclusion) && c.app?.slug !== "github-actions").map((c) => c.name);
    throw new Error(`no failed GitHub Actions runs to rerun${others.length ? `; failing: ${[...new Set(others)].join(", ")}, which isn't GitHub Actions` : ""}`);
  }
  for (const r of failed) await deps.api(["-X", "POST", `repos/${pr.repo}/actions/runs/${r.id}/rerun-failed-jobs`]);
  return failed.length;
}

export interface MergeAsyncDeps {
  /** Runs `gh api` with these arguments and returns its output; throws on an error response. */
  api(args: string[]): Promise<string>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
  /** How long to keep asking about a merge GitHub is still doing. */
  waitMs?: number;
}

/**
 * Squash-merges through GitHub's asynchronous merge API, the one that works for every PR: GitHub requires it for a
 * PR in a stack, and it uses the branch's merge queue when there is one. `sha` pins the commit that was checked,
 * so a push since then cancels the merge. A merge queue takes neither: it uses its own merge method, and runs the
 * checks again on what it merges. GitHub answers pending, merged, enqueued or failed; while pending, asks again.
 * In a stack it would also merge the open PRs below; the dashboard only offers the bottom one, which has none.
 */
export async function mergeAsync(pr: PullRequest, head: string, deps: MergeAsyncDeps): Promise<MergeOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const path = `repos/${pr.repo}/pulls/${pr.number}/merge-async`;
  const params = pr.mergeQueue ? [] : ["-f", "merge_method=squash", "-f", `sha=${head}`];
  let r = JSON.parse(await deps.api(["-X", "PUT", path, ...params]));
  const uuid = r.details?.uuid;
  const until = now() + (deps.waitMs ?? 90_000);
  while (r.status === "pending" && uuid && now() < until) {
    await sleep(3_000);
    r = JSON.parse(await deps.api([`${path}/${uuid}`]));
  }
  switch (r.status) {
    case "merged": return "merged";
    case "enqueued": return "queued";
    case "pending": return "pending";
    default: throw new Error(r.details?.message ?? `GitHub couldn't merge it (${r.status ?? "no answer"})`);
  }
}
