import type { PullRequest } from "../types";
import { run } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost } from "./types";

const QUERY = `query($q:String!){viewer{login} search(query:$q,type:ISSUE,first:100){nodes{... on PullRequest{
  number title url isDraft headRefName baseRefName updatedAt reviewDecision
  author{login} repository{nameWithOwner}
  commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}
  latestOpinionatedReviews(first:20){nodes{author{__typename login} state submittedAt}}
  reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{slug} ... on Bot{login}}}}
}}}}`;

async function search(q: string, env?: AdapterContext["env"]): Promise<{ viewer?: string; prs: PullRequest[] }> {
  const out = await run(["gh", "api", "graphql", "-f", `q=${q}`, "-f", `query=${QUERY}`], { env });
  const data = JSON.parse(out).data;
  const nodes = data.search.nodes as any[];
  return { viewer: data.viewer?.login, prs: nodes
    .filter((n) => n?.number)
    .map((n) => ({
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
    })) };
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
    async merge(pr, ctx) {
      await run(["gh", "pr", "merge", pr.url, "--squash"], { env: ctx.env, timeoutMs: 60_000 });
    },
  };
}
