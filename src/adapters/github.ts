import type { CiState, PullRequest } from "../types";
import { run } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost, MergeOutcome } from "./types";

const PR_FIELDS = `
  number title url isDraft headRefName baseRefName updatedAt reviewDecision mergeStateStatus isInMergeQueue
  author{login} repository{nameWithOwner defaultBranchRef{name}}
  commits(last:1){nodes{commit{oid committedDate statusCheckRollup{state}}}}
  latestOpinionatedReviews(first:20){nodes{author{__typename login} state submittedAt}}
  reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{slug} ... on Bot{login}}}}
  reviewThreads(first:100){nodes{isResolved}}`;

const QUERY = `query($q:String!){viewer{login} search(query:$q,type:ISSUE,first:100){nodes{... on PullRequest{${PR_FIELDS}}}}}`;

/**
 * One PR as it is now, the CI state of the branch it merges into (null there means the repo runs no CI), and
 * whether that branch has a merge queue.
 */
const ONE = `query($owner:String!,$name:String!,$number:Int!,$base:String!,$branch:String!){repository(owner:$owner,name:$name){
  pullRequest(number:$number){${PR_FIELDS}}
  ref(qualifiedName:$base){target{... on Commit{statusCheckRollup{state}}}}
  mergeQueue(branch:$branch){url}
}}`;

async function search(q: string, env?: AdapterContext["env"]): Promise<{ viewer?: string; prs: PullRequest[] }> {
  const out = await run(["gh", "api", "graphql", "-f", `q=${q}`, "-f", `query=${QUERY}`], { env });
  const data = JSON.parse(out).data;
  const nodes = data.search.nodes as any[];
  return { viewer: data.viewer?.login, prs: nodes.filter((n) => n?.number).map(toPr) };
}

function toPr(n: any): PullRequest {
  return {
      repo: n.repository.nameWithOwner,
      number: n.number,
      title: n.title,
      url: n.url,
      branch: n.headRefName,
      ...(n.baseRefName ? { base: n.baseRefName } : {}),
      draft: n.isDraft,
      reviewDecision: n.reviewDecision ?? null,
      ci: n.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
      updatedAt: n.updatedAt,
      author: n.author?.login ?? "",
      reviews: (n.latestOpinionatedReviews?.nodes ?? []).map((r: any) => ({
        author: r.author?.login ?? "", state: r.state, submittedAt: r.submittedAt, bot: r.author?.__typename === "Bot",
      })),
      lastCommitAt: n.commits.nodes[0]?.commit.committedDate ?? null,
      requestedReviewers: (n.reviewRequests?.nodes ?? [])
        .map((r: any) => r.requestedReviewer?.login ?? (r.requestedReviewer?.slug ? `@${r.requestedReviewer.slug}` : ""))
        .filter(Boolean),
    ...(n.mergeStateStatus ? { mergeState: n.mergeStateStatus } : {}),
    ...(n.repository.defaultBranchRef?.name ? { defaultBranch: n.repository.defaultBranchRef.name } : {}),
    ...(n.isInMergeQueue ? { inMergeQueue: true } : {}),
    ...(n.reviewThreads ? { openThreads: n.reviewThreads.nodes.filter((t: any) => !t.isResolved).length } : {}),
  };
}

async function latest(pr: PullRequest, env?: AdapterContext["env"]): Promise<{ pr: PullRequest; head: string; baseCi: CiState }> {
  const [owner, name] = pr.repo.split("/");
  const out = await run([
    "gh", "api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${pr.number}`,
    "-f", `base=refs/heads/${pr.base ?? ""}`, "-f", `branch=${pr.base ?? ""}`, "-f", `query=${ONE}`,
  ], { env, timeoutMs: 30_000 });
  const repo = JSON.parse(out).data.repository;
  const n = repo.pullRequest;
  return { pr: { ...toPr(n), mergeQueue: !!repo.mergeQueue }, head: n.commits.nodes[0]?.commit.oid ?? "", baseCi: repo.ref?.target?.statusCheckRollup?.state ?? null };
}

/**
 * `github` adapter, via the gh CLI. Options: query (extra search qualifiers, e.g. "org:acme").
 * gh's own auth is used; GH_TOKEN from an envFile works too.
 */
export function githubAdapter(opts: AdapterOptions): CodeHost {
  const scope = typeof opts.query === "string" ? opts.query : "";
  return {
    async collect(ctx) {
      const [mine, requested] = await Promise.all([
        search(`is:pr is:open archived:false author:@me ${scope}`, ctx.env),
        search(`is:pr is:open archived:false review-requested:@me ${scope}`, ctx.env),
      ]);
      return { myPrs: mine.prs, reviewRequests: requested.prs, viewer: mine.viewer ?? requested.viewer };
    },
    latest: (pr, ctx) => latest(pr, ctx.env),
    merge: (pr, ctx, head) =>
      mergeAsync(pr, head, { api: (args) => run(["gh", "api", ...args], { env: ctx.env, timeoutMs: 30_000 }) }),
    rerunFailed: (pr, ctx, head) =>
      rerunFailed(pr, head, { api: (args) => run(["gh", "api", ...args], { env: ctx.env, timeoutMs: 30_000 }) }),
  };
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
