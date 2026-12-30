// What the god's-eye UI tests share: a neutral factory, the dashboard served by the real routes, and a page on it.
import { afterAll, afterEach, beforeAll } from "bun:test";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from "playwright";
import type { PastSession, SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { buildFeature } from "../../src/features";
import { pastSessionMatcher } from "../../src/past-sessions";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import { type ToolConfig, toolInfo } from "../../src/serve/tools";
import { type FeatureGraph, type FeatureTicket, type PullRequest, SCHEMA_VERSION, type Session, type Snapshot, type Station, type Worktree } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.parse("2026-12-01T12:00:00Z");
export const CHECKOUT = "Checkout v2";
export const CHECKOUT_HASH = "#factory=Checkout%20v2";
export const DESKTOP = { width: 1280, height: 720 };
export const IPAD_SIDE = { width: 1180, height: 820 };
export const IPAD_UPRIGHT = { width: 820, height: 1180 };
export const PHONE = { width: 390, height: 844 };
export const PHONE_SIDE = { width: 844, height: 390 };
/** Where the stub tool lives: nothing is loaded from it, the page only asks to open it. */
export const TOOL_URL = "http://127.0.0.1:4777";

const ticket = (n: number, group: string, size: number | undefined, over: Partial<FeatureTicket> = {}): FeatureTicket => ({
  key: `CHK-${n}`, title: `Ticket CHK-${n}`, status: "To Do", statusCategory: "new", url: `https://tracker.test/browse/CHK-${n}`, group, ...(size !== undefined && { size }), ...over,
});
export const pr = (number: number, branch: string, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/app", number, title: `PR ${number}`, url: `https://code.test/acme/app/pull/${number}`, branch, base: "main", defaultBranch: "main",
  draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN", updatedAt: "2026-11-30T00:00:00Z", author: "me",
  reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"], ...over,
});
const link = (blocker: string, blocked: string) => ({ blocker, blocked });
const KEY_PATTERN = /^([A-Z]+-\d+)/;

/**
 * Four waves in two lanes. Payments: CHK-1 is done, then CHK-2 (in review, PR #12, an agent on it), CHK-3 and CHK-4
 * are the critical path. Receipts: CHK-5 (ready) frees CHK-6, and with 21 points they are the heaviest chain; CHK-7
 * is held by a person, CHK-8 by PAY-1 outside, CHK-9 needs me (PR #15 is failing), and CHK-10 is ready and unsized.
 */
export const GRAPH: FeatureGraph = {
  name: CHECKOUT,
  tickets: [
    ticket(1, "Payments", 3, { status: "Done", statusCategory: "done" }),
    ticket(2, "Payments", 5, { title: "Payment form posts to the new service" }),
    ticket(3, "Payments", 2),
    ticket(4, "Payments", 3),
    ticket(5, "Receipts", 8, { title: "Receipt email is sent on payment" }),
    ticket(6, "Receipts", 13),
    ticket(7, "Receipts", 1, { holds: [{ reason: "Waiting on the legal wording" }], owner: "Sam Lee" }),
    ticket(8, "Receipts", 2),
    ticket(9, "Receipts", 2),
    ticket(10, "Receipts", undefined),
    { key: "PAY-1", title: "Ticket PAY-1", status: "To Do", statusCategory: "new", url: "https://tracker.test/browse/PAY-1", outside: true },
  ],
  links: [link("CHK-1", "CHK-2"), link("CHK-2", "CHK-3"), link("CHK-3", "CHK-4"), link("CHK-5", "CHK-6"), link("PAY-1", "CHK-8")],
};
/** The same shape with no sizes, so nothing is counted in points and no chain is heavier than the critical path. */
export const UNSIZED: FeatureGraph = {
  name: CHECKOUT,
  tickets: [ticket(1, "Payments", undefined), ticket(2, "Payments", undefined), ticket(3, "Receipts", undefined)],
  links: [link("CHK-1", "CHK-2")],
};
const STATIONS: Station[] = [{ name: "Build", signals: ["worktree"] }, { name: "Review", gate: true, signals: ["review"] }, { name: "Merge", signals: ["approved"] }];
const PRS = [pr(12, "CHK-2-payment-form"), pr(15, "CHK-9-receipt-pdf", { ci: "FAILURE" })];
const SESSIONS: Session[] = [{ workspaceRef: "WS-1", title: "Payment form", cwd: "/w/CHK-2-payment-form", waiting: false, source: "stub", itemKey: "CHK-2" }];

let browser: Browser;
let context: BrowserContext | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
export let page: Page;
/** What the server is serving: a test changes it, then `push()`es. */
export let snapshot: Snapshot;
/** The addresses the page asked the server to open on the Mac: a PR's. */
export let openedOnMac: string[];
/** The command lines the page asked the server to run on the Mac: a tool's own `open`. */
export let ranOnMac: string[];
/** The agent sessions the page asked to bring forward. */
export let focused: string[];
/** Sends the dashboard the state again, as a read that changed something would. */
export let push: () => void;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
  server?.stop(true);
  server = undefined;
});

interface Opening {
  graph?: FeatureGraph;
  /** The address's fragment. */
  hash?: string;
  viewport?: { width: number; height: number };
  /** A screen a finger uses: taps, and no hover. */
  touch?: boolean;
  /** The computer the page thinks it's on, for its keyboard shortcuts. The one running the tests by default. */
  platform?: "MacIntel" | "Win32";
  /** What this device remembered for Keys | Titles. */
  cards?: "keys" | "titles";
  /** What this device remembered for God's-eye | Orbit. */
  picture?: "gods-eye" | "orbit";
  /** Whether the config offers Orbit (serve.orbit). On here, so the orbit chart can be tested; off in a real config. */
  orbit?: boolean;
  /** A reader who hasn't asked for less motion, so the orbit's rings drift. */
  motion?: boolean;
  /** A tool named Great Scott: with a page for a factory's ticket, the same opened by its own command, without one, or shown as a tab in the dashboard. */
  tool?: "ticket" | "own-open" | "plain" | "tab";
  /** More tools, each with a page for an agent or a PR's worktree as its config's links say: running unless `up` is false. */
  linkTools?: LinkTool[];
  /** The work whosemove sees, in place of the neutral factory's: PRs #12 and #15, one agent on CHK-2, and no worktrees. */
  work?: { prs?: PullRequest[]; sessions?: Session[]; worktrees?: Worktree[] };
  /** Past agent sessions, matched to the tickets as the server matches them. None by default. */
  history?: PastSession[];
}

export interface LinkTool {
  id: string;
  name: string;
  links: { agent?: string; worktree?: string };
  up?: boolean;
}

/** Serves the dashboard with one factory and opens it at `hash`, ready once it has rendered. */
export async function open({ graph = GRAPH, hash = CHECKOUT_HASH, viewport = DESKTOP, touch = false, platform, cards, picture, orbit = true, motion = false, tool, linkTools = [], work = {}, history = [] }: Opening = {}) {
  const sessions = work.sessions ?? SESSIONS;
  const { items, needs, myPrs } = buildSnapshot({
    worktrees: work.worktrees ?? [], myPrs: work.prs ?? PRS, reviewRequests: [], tickets: [], sessions, keyPattern: KEY_PATTERN, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  snapshot = {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date(NOW).toISOString(), items, reviewRequests: [], needs, myPrs, sessions,
    features: [buildFeature(graph, items, needs, STATIONS, pastSessionMatcher(history, { keyPattern: KEY_PATTERN, defaultBranches: ["main"] }))], errors: [],
  };
  openedOnMac = [];
  ranOnMac = [];
  focused = [];
  const hasTicketPage = tool === "ticket" || tool === "own-open";
  const config: Record<string, ToolConfig> = {
    ...(tool && { "great-scott": { name: "Great Scott", url: TOOL_URL, show: tool === "tab" ? "tab" : "button", ...(hasTicketPage && { links: { ticket: "/#run={feature}&ticket={key}" } }), ...(tool === "own-open" && { open: "launch {url}" }) } }),
    ...Object.fromEntries(linkTools.map((t) => [t.id, { name: t.name, url: TOOL_URL, show: "button" as const, links: t.links }])),
  };
  const up = Object.fromEntries([...(tool ? [["great-scott", true]] : []), ...linkTools.map((t) => [t.id, t.up ?? true])]);
  const adapter: SessionSource = { collect: async () => [], focus: async (ref) => void focused.push(ref) };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: NOW, env: {} }, label: "sessions (stub)" },
    openUrl: async (url) => void openedOnMac.push(url),
    runOpen: async (line) => void ranOnMac.push(line),
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    refreshNow: async () => snapshot.generatedAt,
    orbit,
    history: () => history,
    ...(Object.keys(config).length && { tools: { config, list: () => toolInfo(config, up) } }),
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: {
      open: (ws) => {
        push = () => ws.send(JSON.stringify({ type: "state", ...state(deps) }));
        push();
      },
      message: () => {},
    },
  });
  if (tool === "tab") config["great-scott"]!.url = `http://127.0.0.1:${server.port}`; // its tab loads this server, not somewhere outside the test
  // Reduced motion, so the camera is where it's going as soon as it's sent there.
  // On bun test's clock (UTC), so a time made here reads the same on the page.
  context = await browser.newContext({ viewport, timezoneId: "UTC", reducedMotion: motion ? "no-preference" : "reduce", ...(touch && { hasTouch: true, isMobile: true }) });
  page = await context.newPage();
  await page.addInitScript(([token, remembered, chart, computer]) => {
    if (computer) Object.defineProperty(navigator, "platform", { get: () => computer });
    localStorage.setItem("work-token", token!);
    if (remembered && !localStorage.getItem("whosemove.cards")) localStorage.setItem("whosemove.cards", remembered);
    if (chart && !localStorage.getItem("whosemove.picture")) localStorage.setItem("whosemove.picture", chart);
    // A new tab would leave the test: note where it would have gone instead.
    const w = window as unknown as { openedTabs: string[] };
    w.openedTabs = [];
    window.open = (url) => (w.openedTabs.push(String(url)), null);
  }, [TOKEN, cards ?? "", picture ?? "", platform ?? ""]);
  await page.goto(`http://127.0.0.1:${server.port}/${hash}`);
  await page.locator("#updated").filter({ hasText: /\d/ }).waitFor();
  await page.locator("#factory-view [data-key]").first().waitFor({ state: "attached" });
}

/** The addresses the page opened in a new tab: a ticket's, or a tool's. */
export const openedTabs = () => page.evaluate(() => (window as unknown as { openedTabs: string[] }).openedTabs);
export const address = () => page.evaluate(() => location.hash);
/** Stops a real link from leaving the page, and notes where it would have gone. */
export async function catchLinks() {
  await page.evaluate(() => {
    document.addEventListener("click", (e) => {
      const a = (e.target as Element).closest("a[target=_blank]") as HTMLAnchorElement | SVGAElement | null;
      if (!a) return;
      e.preventDefault();
      (window as unknown as { followed?: string }).followed = a.getAttribute("href")!;
    }, { capture: true });
  });
}
/** Where the link last clicked would have gone. */
export const followed = () => page.evaluate(() => (window as unknown as { followed?: string }).followed);
export const node = (key: string): Locator => page.locator(`.ge-node[data-key="${key}"]`);
export const edge = (from: string, to: string): Locator => page.locator(`.ge-edge[data-from="${from}"][data-to="${to}"]`);
export const world = (): Locator => page.locator(".ge-world");
export const planet = (key: string): Locator => page.locator(`.go-planet[data-key="${key}"]`);
export const sky = (): Locator => page.locator(".go-sky");
export const classes = async (l: Locator) => (await l.getAttribute("class"))?.split(/\s+/) ?? [];
/** The keys of the nodes carrying a class, in key order. */
export const nodesWith = (cls: string) =>
  page.locator(`.ge-node.${cls}`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.key!).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
/** How far the page's content runs past the window's right edge. */
export const overflow = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
/** Two fingers on `at`, `from` pixels apart, moved until they're `to` apart: a pinch, exactly. */
export async function pinch(at: { x: number; y: number }, from: number, to: number) {
  const cdp = await page.context().newCDPSession(page);
  const fingers = (apart: number) => [{ x: at.x - apart / 2, y: at.y, id: 1 }, { x: at.x + apart / 2, y: at.y, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(from) });
  for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(from + ((to - from) * i) / 8) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}
/** How far the picture is zoomed. */
export const scale = async () => Number(await world().getAttribute("data-scale"));
/** The crumb's parts, in order. */
export const crumb = () => page.locator(".fcrumb > :not(i)").allTextContents();
/** A point on a node away from its key and its ›: a tap there is a tap on the card. */
export const BODY = { x: 60, y: 46 };
/** A point in the corner of a tile's ticket or a bay's token, off its key: a tap there is a tap on the box. */
export const BESIDE_KEY = { x: 3, y: 3 };
/** What a CSS colour token comes to on this page, written the way the browser writes a computed colour. */
export const token = (name: string) =>
  page.evaluate((n) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${n})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, name);

/** Changes what the server serves and sends it, then waits until the page has drawn it. */
export async function update(change: (s: Snapshot) => void) {
  change(snapshot);
  snapshot.generatedAt = new Date(Date.parse(snapshot.generatedAt) + 60_000).toISOString();
  const before = await page.locator("#updated").textContent();
  push();
  await page.locator("#updated").filter({ hasNotText: before ?? "" }).waitFor();
}
/** The factory's card for a ticket, in what the server is serving. */
export const served = (key: string) => snapshot.features[0]!.cards.find((c) => c.key === key)!;
