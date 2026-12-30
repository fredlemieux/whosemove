// A made-up week split across three focuses: work at Acme, a side project in the garden shed, and notes tied to no
// repo. Every name, repo and ticket here is invented.
import { buildSnapshot } from "../../src/engine";
import { buildFeature } from "../../src/features";
import type { Focus, FocusRules } from "../../src/focus";
import { type FeatureGraph, type PullRequest, SCHEMA_VERSION, type Session, type Snapshot, type Ticket, type Worktree } from "../../src/types";

export const NOW = Date.parse("2026-12-01T12:00:00Z");

export const FOCUSES: Focus[] = [
  { name: "work", repos: ["acme/*", "shop"], noRepo: false, tickets: true },
  { name: "side", repos: ["hobbit/*", "garden-shed"], noRepo: false, tickets: false },
  { name: "personal", repos: [], noRepo: true, tickets: false },
];

/** Where the local repos live: the garden shed's own checkout is where its agent works, on main. */
export const ROOTS = { shop: "/dev/shop", "garden-shed": "/dev/garden-shed" };

export const RULES: FocusRules = { focuses: FOCUSES, roots: ROOTS, features: {} };

export const pr = (repo: string, number: number, branch: string, over: Partial<PullRequest> = {}): PullRequest => ({
  repo, number, title: `${repo.split("/")[1]} change ${number}`, url: `https://code.test/${repo}/pull/${number}`, branch, base: "main",
  defaultBranch: "main", draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN", updatedAt: "2026-11-30T00:00:00Z",
  author: "me", reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"], ...over,
});

const ticket = (key: string, title: string): Ticket => ({ key, title, status: "In Progress", statusCategory: "indeterminate", url: `https://tracker.test/browse/${key}` });
const worktree = (repo: string, branch: string): Worktree => ({ repo, path: `/wt/${repo}/${branch}`, branch, lastCommitAt: NOW });

/** Work: a ticket with a PR and a worktree, and a ticket nobody has started. Side: a PR of its own. */
export const MY_PRS = [
  pr("acme/shop", 11, "SHOP-1-basket", { ci: "FAILURE", title: "Basket totals" }),
  pr("hobbit/garden-shed", 4, "seed-trays", { title: "Seed tray planner" }),
];
export const REVIEW_REQUESTS = [pr("acme/billing", 7, "BILL-9-invoices", { author: "sam", title: "Invoice rounding" }), pr("elsewhere/lib", 3, "fix-typo", { author: "kit", title: "Fix a typo" })];
export const TICKETS = [ticket("SHOP-1", "Basket totals"), ticket("SHOP-2", "Gift cards")];
export const WORKTREES = [worktree("shop", "SHOP-1-basket")];

/** An agent on the shop ticket, one in the garden shed's checkout, and one taking notes outside every repo. */
export const SESSIONS: Session[] = [
  { workspaceRef: "WS-1", surfaceId: "SF-1", title: "Basket totals", cwd: "/wt/shop/SHOP-1-basket", waiting: true, source: "hook", state: "asking", question: "Round down?" },
  { workspaceRef: "WS-2", surfaceId: "SF-2", title: "Seed trays", cwd: "/dev/garden-shed/src", waiting: true, source: "hook", state: "asking", question: "Which seeds?" },
  { workspaceRef: "WS-3", surfaceId: "SF-3", title: "Reading list", cwd: "/notes", waiting: false, source: "hook", state: "working", updatedAt: new Date(NOW).toISOString() },
];

/** A factory whose ticket has an Acme PR, and one whose tickets nobody has started. */
export const FACTORIES: FeatureGraph[] = [
  { name: "Checkout", tickets: [{ ...ticket("SHOP-1", "Basket totals") }], links: [] },
  { name: "Allotment", tickets: [{ ...ticket("PLOT-1", "Dig the beds"), status: "To Do", statusCategory: "new" }], links: [] },
];

export function focusSnapshot(): Snapshot {
  const built = buildSnapshot({
    worktrees: WORKTREES, myPrs: MY_PRS, reviewRequests: REVIEW_REQUESTS, tickets: TICKETS, sessions: SESSIONS,
    keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  return {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date(NOW).toISOString(), ...built, reviewRequests: REVIEW_REQUESTS, sessions: SESSIONS,
    features: FACTORIES.map((f) => buildFeature(f, built.items, built.needs)), errors: [],
  };
}
