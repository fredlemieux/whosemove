// What both README screenshot scripts share: made-up PRs and agents, the focuses and the tool they're configured with,
// a dashboard server on a free port fed a fixed snapshot, and a capture in each theme into assets/readme.
// Every name, repo, ticket and login in these scripts is invented.
import "./sandbox"; // first: it points whosemove's state files elsewhere before src/ reads where they are
import { setSystemTime } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { buildSnapshot } from "../../src/engine";
import { focusView, type FocusRules } from "../../src/focus";
import { handle, state, type ServeDeps } from "../../src/serve/app";
import { toolInfo, type ToolsConfig } from "../../src/serve/tools";
import { SCHEMA_VERSION, type FeatureView, type Need, type PullRequest, type Session, type Snapshot, type WorkItem } from "../../src/types";

const ROOT = resolve(import.meta.dir, "../..");
const OUT = `${ROOT}/assets/readme`;
const TOKEN = "shots-token";
/** 1180 px wide at this scale is 1600 px, twice the README's 800 px frame. */
const SCALE = 1.356;
const THEMES = ["dark", "light"] as const;
/** Narrower than this, a page is taken as a touch screen: the phone, not the tablet in landscape. */
const TOUCH_BELOW_PX = 1100;

/** The moment every picture is taken, on the server and in the page, so a retake of an unchanged page is the same. */
const NOW = Date.parse("2026-12-01T14:50:00Z");
setSystemTime(NOW);
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
export const inMinutes = (min: number) => ago(-min);
export const KEY_PATTERN = /^([A-Z]+-\d+)/;

export const pr = (number: number, branch: string, title: string, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/app", number, title, url: `https://example.test/acme/app/pull/${number}`, branch,
  base: "main", defaultBranch: "main", draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN",
  updatedAt: ago(180), author: "me", reviews: [], lastCommitAt: ago(600), requestedReviewers: ["teammate"], ...over,
});

export const agent = (key: string | undefined, title: string, over: Partial<Session> = {}): Session => ({
  workspaceRef: `WS-${title}`, surfaceId: `SF-${title}`, title, cwd: `/Users/sam/code/${key ? `app-${key}` : "docs"}`, waiting: false, source: "hook",
  state: "working", updatedAt: ago(3), hookSessionId: `H-${title}`, ...(key && { itemKey: key }), ...over,
});

/** What both scripts show, so the dashboard and the inbox tell the same story. */
export const PAGINATE = pr(870, "ABC-12-work", "Paginate the issues endpoint", { reviewDecision: "CHANGES_REQUESTED", reviews: [{ author: "reviewer", state: "CHANGES_REQUESTED", submittedAt: ago(120) }], requestedReviewers: [] });
export const CACHE = pr(861, "ABC-9-work", "Cache tenant lookups", { reviewDecision: "APPROVED", requestedReviewers: [], reviews: [{ author: "teammate", state: "APPROVED", submittedAt: ago(60) }] });
export const WEBHOOKS = pr(866, "ABC-15-work", "Retry webhook deliveries", { reviewDecision: "CHANGES_REQUESTED", reviews: [{ author: "lint-bot", state: "CHANGES_REQUESTED", submittedAt: ago(90), bot: true }], requestedReviewers: [] });
const REVIEW_REQUESTS = [pr(873, "ABC-41-work", "Rename the events channel", { author: "teammate", requestedReviewers: ["me"] })];
export const AUDIT_LOG = agent("ABC-20", "ABC-20 audit log", { waiting: true, state: "asking", question: "Which retention period should the audit log use: 30, 90 or 365 days?", updatedAt: ago(4) });

/** A snapshot of these PRs and agents, read two minutes ago, with the factories `featuresOf` builds from its items. */
export function snapshotOf(myPrs: PullRequest[], sessions: Session[], featuresOf: (items: WorkItem[], needs: Need[]) => FeatureView[] = () => []): Snapshot {
  const raw = { worktrees: [], myPrs, reviewRequests: REVIEW_REQUESTS, tickets: [], sessions };
  const built = buildSnapshot({ ...raw, keyPattern: KEY_PATTERN, now: NOW, staleAfterMs: 7 * 86_400_000, viewer: "me" });
  return { schemaVersion: SCHEMA_VERSION, generatedAt: ago(2), ...built, reviewRequests: REVIEW_REQUESTS, sessions, features: featuresOf(built.items, built.needs), errors: [] };
}

/** Work at Acme, a side project, and notes tied to no repo: the switcher shows All and these three. */
const FOCUS: FocusRules = {
  focuses: [
    { name: "work", repos: ["acme/*"], noRepo: false, tickets: true },
    { name: "side", repos: ["hobbit/*"], noRepo: false, tickets: false },
    { name: "personal", repos: [], noRepo: true, tickets: false },
  ],
  roots: {},
  features: {},
};

/** One tool, so the header has its Tools button. With `agentChips` its chips are on agents and past sessions too. */
const tools = (agentChips: boolean): ToolsConfig => ({
  "great-scott": {
    name: "Great Scott", url: "http://127.0.0.1:4777", show: "button",
    links: { ticket: "/#run={feature}&ticket={key}", ...(agentChips && { agent: "/#session={sessionId}" }) },
  },
});

/** A dashboard's server deps with nothing behind them: every action answers without doing anything. */
export function baseDeps(snapshot: Snapshot, { agentChips = false } = {}): ServeDeps {
  const config = tools(agentChips);
  return {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: ["waiting", "ci", "merge", "changes", "bot-changes", "review", "conflicts"],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter: { collect: async () => [], focus: async () => {} }, ctx: { now: NOW, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    runOpen: async () => {},
    changed: () => {},
    webDir: `${ROOT}/web`,
    assetsDir: `${ROOT}/assets`,
    mergePr: async () => ({ ok: true, outcome: "merged" }),
    rerunCi: async () => ({ ok: true, runs: 1 }),
    refreshNow: async () => snapshot.generatedAt,
    focus: { names: FOCUS.focuses.map((f) => f.name), view: (s, name) => focusView(s, FOCUS, name) },
    tools: { config, list: () => toolInfo(config, { "great-scott": true }) },
  };
}

function serve(deps: ServeDeps) {
  return Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
}

export type Size = { width: number; height: number };
export const LAND: Size = { width: 1180, height: 820 }, INBOX: Size = { width: 1366, height: 1024 }, PHONE: Size = { width: 390, height: 844 };

export type ShotOpts = {
  /** The address after the page, e.g. "#factory". */
  hash?: string;
  /** A selector that is on the page once it has drawn what the picture is of. */
  ready?: string;
  cards?: "keys" | "titles";
  picture?: "gods-eye" | "orbit";
  /** Something to do on the page before it is taken. */
  act?: (page: Page) => Promise<void>;
};

let browser: Browser | undefined;

/** Takes `name` in each theme, as <name>-dark.png and <name>-light.png, each on a server of its own. */
export async function shot(name: string, size: Size, deps: () => ServeDeps, opts: ShotOpts = {}) {
  browser ??= await chromium.launch();
  for (const theme of THEMES) {
    const server = serve(deps());
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: SCALE, timezoneId: "UTC", locale: "en-GB", hasTouch: size.width < TOUCH_BELOW_PX, reducedMotion: "reduce" });
    try {
      await capture(await ctx.newPage(), `${OUT}/${name}-${theme}.png`, theme, server.url, opts);
    } finally {
      await ctx.close();
      server.stop(true);
    }
  }
}

async function capture(page: Page, path: string, theme: string, server: URL, opts: ShotOpts) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(([token, theme, cards, picture]: string[]) => {
    localStorage.setItem("work-token", token!);
    localStorage.setItem("work-theme", theme!);
    if (cards) localStorage.setItem("whosemove.cards", cards);
    if (picture) localStorage.setItem("whosemove.picture", picture);
    window.open = () => null;
  }, [TOKEN, theme, opts.cards ?? "", opts.picture ?? ""]);
  await page.goto(new URL(opts.hash ?? "", server).href);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
  if (opts.ready) await page.locator(opts.ready).first().waitFor({ state: "attached" });
  await opts.act?.(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path });
  const over = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  console.log(path, over > 0 ? `!! the page overflows sideways by ${over}px` : "");
  // A picture of a broken layout shouldn't pass quietly: this script still takes the rest, then fails.
  if (over > 0) process.exitCode = 1;
}

export const done = () => browser?.close();
