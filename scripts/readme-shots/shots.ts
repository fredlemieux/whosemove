// The README's phone and agent inbox pictures: Your moves with agents and PRs but no factories.
//   bun scripts/readme-shots/shots.ts   (or bun run readme-shots, for every picture)
import { AUDIT_LOG, CACHE, INBOX, PAGINATE, PHONE, WEBHOOKS, agent, ago, baseDeps, done, pr, shot, snapshotOf } from "./lib";

const myPrs = [
  PAGINATE,
  pr(864, "ABC-17-work", "Split the readings table", { ci: "FAILURE" }),
  CACHE,
  pr(859, "ABC-22-work", "Move tenant settings behind the config service", { reviewDecision: "APPROVED", requestedReviewers: [], mergeState: "DIRTY" }),
  WEBHOOKS,
  pr(868, "ABC-26-work", "Trim the alarm payload", { updatedAt: ago(2880) }),
  pr(871, "ABC-30-work", "Add checkout retries"),
  pr(872, "ABC-31-work", "Show retry state at checkout", { base: "ABC-30-work", draft: true }),
];
const sessions = [
  agent("ABC-17", "ABC-17 fix CI", { waiting: true, state: "blocked", question: "Allow Bash: pnpm test --filter readings?", updatedAt: ago(12) }),
  AUDIT_LOG,
  agent("ABC-33", "ABC-33 dark mode", { updatedAt: ago(1) }),
  agent(undefined, "docs refresh", { updatedAt: ago(7) }),
  agent("ABC-12", "ABC-12 pagination", { state: "finished", updatedAt: ago(22) }),
  agent("ABC-5", "ABC-5 spike", { updatedAt: ago(300) }),
];

/** What the audit log agent's terminal shows in the inbox. */
const SCREEN = `● The audit log needs a retention period before I write the cleanup job.

┌──────────────────────────────────────────────────────────────┐
│ Which retention period should the audit log use?             │
│                                                              │
│ ❯ 1. 30 days                                                 │
│   2. 90 days (matches the events table)                      │
│   3. 365 days                                                │
│   4. Type something else                                     │
└──────────────────────────────────────────────────────────────┘
`;

function deps() {
  const base = baseDeps(snapshotOf(myPrs, sessions));
  return { ...base, sessions: { ...base.sessions, adapter: { ...base.sessions.adapter, read: async () => SCREEN, send: async () => {} } } };
}

await shot("phone", PHONE, deps);
await shot("inbox", INBOX, deps, { act: (p) => p.locator("#agents .tile", { hasText: "audit log" }).click() });
await done();
