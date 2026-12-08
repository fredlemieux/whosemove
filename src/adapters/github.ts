import type { CiState, PullRequest } from "../types";
import { run } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost } from "./types";

const PR_FIELDS = `
  number title url isDraft headRefName baseRefName updatedAt reviewDecision mergeStateStatus
  author{login} repository{nameWithOwner}
  commits(last:1){nodes{commit{oid committedDate statusCheckRollup{state}}}}
  latestOpinionatedReviews(first:20){nodes{author{__typename login} state submittedAt}}
  reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{slug} ... on Bot{login}}}}
  reviewThreads(first:100){nodes{isResolved}}`;

const QUERY = `query($q:String!){viewer{login} search(query:$q,type:ISSUE,first:100){nodes{... on PullRequest{${PR_FIELDS}}}}}`;

/** One PR as it is now, and the CI state of the branch it merges into (null there means the repo runs no CI). */
const ONE = `query($owner:String!,$name:String!,$number:Int!,$base:String!){repository(owner:$owner,name:$name){
  pullRequest(number:$number){${PR_FIELDS}}
  ref(qualifiedName:$base){target{... on Commit{statusCheckRollup{state}}}}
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
    ...(n.reviewThreads ? { openThreads: n.reviewThreads.nodes.filter((t: any) => !t.isResolved).length } : {}),
  };
}

async function latest(pr: PullRequest, env?: AdapterContext["env"]): Promise<{ pr: PullRequest; head: string; baseCi: CiState }> {
  const [owner, name] = pr.repo.split("/");
  const out = await run([
    "gh", "api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${pr.number}`,
    "-f", `base=refs/heads/${pr.base ?? ""}`, "-f", `query=${ONE}`,
  ], { env, timeoutMs: 30_000 });
  const repo = JSON.parse(out).data.repository;
  const n = repo.pullRequest;
  return { pr: toPr(n), head: n.commits.nodes[0]?.commit.oid ?? "", baseCi: repo.ref?.target?.statusCheckRollup?.state ?? null };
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
    async merge(pr, ctx, head) {
      // --match-head-commit: if anything was pushed since it was checked, GitHub refuses rather than merging unchecked code.
      await run(["gh", "pr", "merge", pr.url, "--squash", "--match-head-commit", head], { env: ctx.env, timeoutMs: 60_000 });
    },
  };
}
