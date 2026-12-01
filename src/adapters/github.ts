import type { PullRequest } from "../types";
import { run } from "./exec";
import type { AdapterContext, AdapterOptions, CodeHost } from "./types";

const QUERY = `query($q:String!){search(query:$q,type:ISSUE,first:100){nodes{... on PullRequest{
  number title url isDraft headRefName updatedAt reviewDecision
  author{login} repository{nameWithOwner}
  commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}
  latestOpinionatedReviews(first:20){nodes{author{login} state submittedAt}}
  reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{slug} ... on Bot{login}}}}
}}}}`;

async function search(q: string, env?: AdapterContext["env"]): Promise<PullRequest[]> {
  const out = await run(["gh", "api", "graphql", "-f", `q=${q}`, "-f", `query=${QUERY}`], { env });
  const nodes = JSON.parse(out).data.search.nodes as any[];
  return nodes
    .filter((n) => n?.number)
    .map((n) => ({
      repo: n.repository.nameWithOwner,
      number: n.number,
      title: n.title,
      url: n.url,
      branch: n.headRefName,
      draft: n.isDraft,
      reviewDecision: n.reviewDecision ?? null,
      ci: n.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
      updatedAt: n.updatedAt,
      author: n.author?.login ?? "",
      reviews: (n.latestOpinionatedReviews?.nodes ?? []).map((r: any) => ({
        author: r.author?.login ?? "", state: r.state, submittedAt: r.submittedAt,
      })),
      lastCommitAt: n.commits.nodes[0]?.commit.committedDate ?? null,
      requestedReviewers: (n.reviewRequests?.nodes ?? [])
        .map((r: any) => r.requestedReviewer?.login ?? (r.requestedReviewer?.slug ? `@${r.requestedReviewer.slug}` : ""))
        .filter(Boolean),
    }));
}

/**
 * `github` adapter, via the gh CLI. Options: query (extra search qualifiers, e.g. "org:acme").
 * gh's own auth is used; GH_TOKEN from an envFile works too.
 */
export function githubAdapter(opts: AdapterOptions): CodeHost {
  const scope = typeof opts.query === "string" ? opts.query : "";
  return {
    async collect(ctx) {
      const [myPrs, reviewRequests] = await Promise.all([
        search(`is:pr is:open archived:false author:@me ${scope}`, ctx.env),
        search(`is:pr is:open archived:false review-requested:@me ${scope}`, ctx.env),
      ]);
      return { myPrs, reviewRequests };
    },
  };
}
