// The README's dashboard and factory pictures: Your moves beside three factories, Checkout v2 with stations and the
// session that built one of its tickets.
//   bun scripts/readme-shots/factory-shots.ts   (or bun run readme-shots, for every picture)
import type { Page } from "playwright";
import { AUDIT_LOG, CACHE, KEY_PATTERN, LAND, PAGINATE, WEBHOOKS, agent, ago, baseDeps, done, inMinutes, pr, shot, snapshotOf } from "./lib";
import { buildFeature } from "../../src/features";
import { pastSessionMatcher } from "../../src/past-sessions";
import type { PastSession } from "../../src/adapters/types";
import type { FeatureGraph, FeatureTicket, Need, Station, WorkItem } from "../../src/types";

const myPrs = [
  PAGINATE,
  CACHE,
  WEBHOOKS,
  // The factories' PRs: CHK-2 in review with an agent on it, CHK-9 failing (so it needs me), SRCH-2 a draft.
  pr(12, "CHK-2-payment-form", "Payment form posts to the new service"),
  pr(15, "CHK-9-receipt-pdf", "Receipt as a PDF", { ci: "FAILURE" }),
  pr(21, "SRCH-2-index-titles", "Index product titles", { draft: true, requestedReviewers: [] }),
];
const sessions = [
  AUDIT_LOG,
  agent("CHK-2", "Payment form", { updatedAt: ago(2) }),
  agent("ABC-33", "ABC-33 dark mode", { updatedAt: ago(1) }),
  agent("ABC-36", "ABC-36 CSV export", { state: "paused", resetsAt: inMinutes(150), updatedAt: ago(9) }),
];
/** Agent sessions that ran before: one built CHK-2 on its branch. */
const history: PastSession[] = [
  { sessionId: "past-chk-2", source: "claude-transcripts", project: "-Users-sam-code-app-CHK-2", branches: ["CHK-2-payment-form"], prs: [], startedAt: ago(26 * 60), endedAt: ago(24 * 60) },
];

const ticket = (key: string, group: string, size: number | undefined, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key, title: `Ticket ${key}`, status: "To Do", statusCategory: "new", url: `https://tracker.test/browse/${key}`, group, ...(size !== undefined && { size }), ...over,
});
const link = (blocker: string, blocked: string) => ({ blocker, blocked });
/** A copy of the god's-eye UI harness's feature (test/ui/gods-eye.harness.ts), with titles. */
const CHECKOUT: FeatureGraph = {
  name: "Checkout v2",
  tickets: [
    ticket("CHK-1", "Payments", 3, { status: "Done", statusCategory: "done", title: "Payment service accepts a card" }),
    ticket("CHK-2", "Payments", 5, { title: "Payment form posts to the new service" }),
    ticket("CHK-3", "Payments", 2, { title: "Saved cards" }),
    ticket("CHK-4", "Payments", 3, { title: "Remove the old payment form" }),
    ticket("CHK-5", "Receipts", 8, { title: "Receipt email is sent on payment" }),
    ticket("CHK-6", "Receipts", 13, { title: "Receipt history page" }),
    ticket("CHK-7", "Receipts", 1, { title: "Receipt footer wording", holds: [{ reason: "Waiting on the legal wording" }], owner: "Sam Lee" }),
    ticket("CHK-8", "Receipts", 2, { title: "Receipts for refunds" }),
    ticket("CHK-9", "Receipts", 2, { title: "Receipt as a PDF" }),
    ticket("CHK-10", "Receipts", undefined, { title: "Receipt email in plain text" }),
    { key: "PAY-1", title: "Refunds API", status: "To Do", statusCategory: "new", url: "https://tracker.test/browse/PAY-1", outside: true },
  ],
  links: [link("CHK-1", "CHK-2"), link("CHK-2", "CHK-3"), link("CHK-3", "CHK-4"), link("CHK-5", "CHK-6"), link("PAY-1", "CHK-8")],
};
const CHECKOUT_STATIONS: Station[] = [{ name: "Build", signals: ["worktree"] }, { name: "Review", gate: true, signals: ["review"] }, { name: "Merge", signals: ["approved"] }];
const SEARCH: FeatureGraph = {
  name: "Search revamp",
  tickets: [
    ticket("SRCH-1", "Index", 3, { status: "Done", statusCategory: "done", title: "Search index schema" }),
    ticket("SRCH-2", "Index", 5, { status: "In Progress", statusCategory: "indeterminate", title: "Index product titles" }),
    ticket("SRCH-3", "Results", 3, { title: "Rank results by title match" }),
    ticket("SRCH-4", "Results", 2, { title: "Empty results page" }),
    ticket("SRCH-5", "Results", 2, { title: "Highlight the matched words" }),
  ],
  links: [link("SRCH-1", "SRCH-2"), link("SRCH-2", "SRCH-3"), link("SRCH-3", "SRCH-5")],
};
const ONBOARDING: FeatureGraph = { name: "Onboarding emails", tickets: [], links: [] };

const features = (items: WorkItem[], needs: Need[]) => [
  buildFeature(CHECKOUT, items, needs, CHECKOUT_STATIONS, pastSessionMatcher(history, { keyPattern: KEY_PATTERN, defaultBranches: ["main"] })),
  buildFeature(SEARCH, items, needs),
  { ...buildFeature(ONBOARDING, items, needs), warnings: ["Not read yet"] },
];

function deps({ agentChips = false } = {}) {
  return { ...baseDeps(snapshotOf(myPrs, sessions, features), { agentChips }), orbit: true, history: () => history };
}

const FACTORY = "#factory=Checkout%20v2";
const ready = "#factory-view [data-key]";
const selectCHK3 = async (p: Page) => {
  await p.locator('.ge-node[data-key="CHK-3"]').hover({ position: { x: 60, y: 46 } });
  await p.waitForTimeout(400);
};

/** Opens Jump to… on Your moves after visiting a few places, so its hub has recent places to list. */
const openJumpHub = async (p: Page) => {
  for (const hash of ["#factory", `${FACTORY}&ticket=CHK-9`, "#factory=Search%20revamp", FACTORY, ""]) {
    await p.evaluate((h) => { location.hash = h; }, hash);
    await p.waitForTimeout(300);
  }
  await p.locator("#jump-open").click();
  await p.locator("#jump .jump-box").waitFor();
};

await shot("dashboard", LAND, deps, { ready: "#needs .tile" });
await shot("gods-eye", LAND, deps, { hash: FACTORY, cards: "titles", ready, picture: "gods-eye" });
await shot("gods-eye-hover", LAND, deps, { hash: FACTORY, cards: "titles", ready, picture: "gods-eye", act: selectCHK3 });
await shot("orbit", LAND, deps, { hash: FACTORY, cards: "titles", ready, picture: "orbit" });
await shot("overview", LAND, deps, { hash: "#factory", ready: ".frow" });
await shot("ticket", LAND, () => deps({ agentChips: true }), { hash: `${FACTORY}&ticket=CHK-2`, cards: "titles", ready: ".ge-ticket", picture: "gods-eye" });
await shot("jump", LAND, deps, { ready: "#needs .tile", act: openJumpHub });
await done();
