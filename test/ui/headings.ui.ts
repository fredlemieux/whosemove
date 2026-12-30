// The section headings' counts, and the classes that colour a tile by whose move it is or what state it's in,
// in a real browser against the real routes. Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import type { PullRequest, Session, Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const NOW = Date.now(); // the server sorts agents into active and quiet by the real clock
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

/** One of my PRs, waiting on its reviewer unless told otherwise. */
const pr = (number: number, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/app", number, title: `PR ${number}`, url: `https://gh/acme/app/pull/${number}`, branch: `ABC-${number}-thing`,
  base: "main", defaultBranch: "main", draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN",
  updatedAt: minutesAgo(600), author: "me", reviews: [], lastCommitAt: minutesAgo(900), requestedReviewers: ["rev"],
  ...over,
});
const failing = (number: number) => pr(number, { ci: "FAILURE" });
const approved = (number: number) => pr(number, { reviewDecision: "APPROVED", requestedReviewers: [] });
/** An agent the hook knows, at work a minute ago unless told otherwise. */
const agent = (name: string, over: Partial<Session> = {}): Session => ({
  workspaceRef: `WS-${name}`, surfaceId: `SF-${name}`, title: name, cwd: "/w", waiting: false, source: "hook",
  state: "working", updatedAt: minutesAgo(1), ...over,
});
const waitingAgent = (name: string) => agent(name, { waiting: true, state: "asking", question: "Which one?" });
const finishedAgent = (name: string, over: Partial<Session> = {}) => agent(name, { state: "finished", ...over });
/** Ten tonight on this computer's clock (the browser's too), so the page writes it "22:00" whenever the test runs. */
const tonightAtTen = () => new Date(new Date().setHours(22, 0, 0, 0)).toISOString();
const pausedAgent = (name: string, over: Partial<Session> = {}) => agent(name, { state: "paused", resetsAt: tonightAtTen(), ...over });

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  await page?.close();
  server?.stop(true);
  server = undefined;
});

/** Serves the dashboard for these PRs and agents and opens it, ready once it has rendered. */
async function open(s: { prs?: PullRequest[]; sessions?: Session[] }) {
  const sessions = s.sessions ?? [];
  const built = buildSnapshot({
    worktrees: [], myPrs: s.prs ?? [], reviewRequests: [], tickets: [], sessions,
    keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000,
  });
  const snapshot: Snapshot = { schemaVersion: 4, generatedAt: new Date(NOW).toISOString(), ...built, reviewRequests: [], sessions, features: [], errors: [] };
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: NOW, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    runOpen: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
  page = await browser.newPage({ timezoneId: "UTC" }); // bun test's clock, so a time made here reads the same there
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await page.locator("#counters .counter").first().waitFor();
}

/** The count after a section's name, or null when it shows none. */
const note = async (heading: string) => ((await page.locator(`#${heading} em`).count()) ? page.locator(`#${heading} em`).textContent() : null);
const counter = (label: string) => page.locator("#counters .counter", { hasText: label });
const classes = async (selector: string) => (await page.locator(selector).first().getAttribute("class"))?.split(/\s+/) ?? [];
const prRow = (n: number) => `#prs .tile:has(.key:text-is("#${n}"))`;
const agentTile = (name: string) => `#agents .tile:has(.title:text-is("${name}"))`;

describe("the Needs you heading", () => {
  describe("with one need", () => {
    beforeEach(() => open({ prs: [failing(1)] }));

    test("says one move is yours", async () => {
      expect(await note("needs-h")).toBe("1 move is yours");
    });
  });

  describe("with several needs", () => {
    beforeEach(() => open({ prs: [failing(1), failing(2), approved(3)] }));

    test("says how many moves are yours", async () => {
      expect(await note("needs-h")).toBe("3 moves are yours");
    });
  });

  describe("with no needs", () => {
    beforeEach(() => open({ prs: [pr(1)] }));

    test("shows no count", async () => {
      expect(await note("needs-h")).toBeNull();
    });
  });

  describe("narrowed by a counter", () => {
    beforeEach(async () => {
      await open({ prs: [failing(1), approved(2), approved(3)] });
      await counter("CI red").click();
    });

    test("counts only the needs still shown", async () => {
      expect(await note("needs-h")).toBe("1 move is yours");
    });
  });
});

describe("the Agents heading", () => {
  describe("with agents waiting and agents working", () => {
    beforeEach(() => open({ sessions: [waitingAgent("one"), agent("two"), agent("three")] }));

    test("counts each", async () => {
      expect(await note("agents-h")).toBe("1 waiting on you · 2 working");
    });
  });

  describe("with only agents working", () => {
    beforeEach(() => open({ sessions: [agent("one"), agent("two")] }));

    test("counts the ones working", async () => {
      expect(await note("agents-h")).toBe("2 working");
    });
  });

  describe("with an agent paused on a usage limit", () => {
    beforeEach(() => open({ sessions: [agent("one"), pausedAgent("two")] }));

    test("counts it as paused, not working", async () => {
      expect(await note("agents-h")).toBe("1 working · 1 paused");
    });
  });

  describe("with an agent that has finished its turn", () => {
    beforeEach(() => open({ sessions: [agent("one"), finishedAgent("two")] }));

    test("doesn't count it as working", async () => {
      expect(await note("agents-h")).toBe("1 working");
    });
  });

  describe("with an agent gone quiet", () => {
    beforeEach(() => open({ sessions: [agent("one"), agent("two", { updatedAt: minutesAgo(600) })] }));

    test("doesn't count it as working", async () => {
      expect(await note("agents-h")).toBe("1 working");
    });
  });

  describe("with no agents", () => {
    beforeEach(() => open({}));

    test("shows no count", async () => {
      expect(await note("agents-h")).toBeNull();
    });
  });
});

describe("the Your PRs heading", () => {
  describe("with PRs on me and PRs on reviewers", () => {
    beforeEach(() => open({ prs: [failing(1), failing(2), pr(3)] }));

    test("counts each side", async () => {
      expect(await note("prs-h")).toBe("2 on you · 1 on reviewers");
    });
  });

  describe("with PRs only on reviewers", () => {
    beforeEach(() => open({ prs: [pr(1), pr(2)] }));

    test("leaves my side out", async () => {
      expect(await note("prs-h")).toBe("2 on reviewers");
    });
  });

  describe("with PRs only on me", () => {
    beforeEach(() => open({ prs: [failing(1)] }));

    test("leaves the reviewers' side out", async () => {
      expect(await note("prs-h")).toBe("1 on you");
    });
  });

  describe("with no PRs", () => {
    beforeEach(() => open({}));

    test("shows no count", async () => {
      expect(await note("prs-h")).toBeNull();
    });
  });

  describe("narrowed to the ones on reviewers", () => {
    beforeEach(async () => {
      await open({ prs: [failing(1), failing(2), pr(3)] });
      await counter("On reviewers").click();
    });

    test("counts only the PRs still shown", async () => {
      expect(await note("prs-h")).toBe("1 on reviewers");
    });
  });
});

describe("whose move a Your PRs row is", () => {
  beforeEach(() => open({ prs: [failing(1), pr(2)] }));

  test("marks a PR waiting on me on-me", async () => {
    expect(await classes(prRow(1))).toContain("on-me");
  });

  test("doesn't mark a PR waiting on me on-them", async () => {
    expect(await classes(prRow(1))).not.toContain("on-them");
  });

  test("marks a PR waiting on reviewers on-them", async () => {
    expect(await classes(prRow(2))).toContain("on-them");
  });

  test("doesn't mark a PR waiting on reviewers on-me", async () => {
    expect(await classes(prRow(2))).not.toContain("on-me");
  });
});

describe("an agent tile's state", () => {
  describe("for an agent at work", () => {
    beforeEach(() => open({ sessions: [agent("one")] }));

    test("is the one class working", async () => {
      expect(await classes(agentTile("one"))).toEqual(["tile", "working"]);
    });
  });

  describe("for an agent waiting on me", () => {
    beforeEach(() => open({ sessions: [waitingAgent("one")] }));

    test("is the one class waiting", async () => {
      expect(await classes(agentTile("one"))).toEqual(["tile", "waiting"]);
    });
  });

  describe("for an agent paused on a usage limit", () => {
    beforeEach(() => open({ sessions: [pausedAgent("one")] }));

    test("is the one class paused", async () => {
      expect(await classes(agentTile("one"))).toEqual(["tile", "paused"]);
    });

    test("says PAUSED", async () => {
      expect(await page.locator(`${agentTile("one")} .badge`).textContent()).toBe("PAUSED");
    });

    test("says when the limit resets", async () => {
      expect(await page.locator(`${agentTile("one")} .pause`).textContent()).toBe("paused · usage limit, resets 22:00");
    });
  });

  describe("for an agent paused with no reset time", () => {
    beforeEach(() => open({ sessions: [pausedAgent("one", { resetsAt: undefined })] }));

    test("says only that it's paused on a usage limit", async () => {
      expect(await page.locator(`${agentTile("one")} .pause`).textContent()).toBe("paused · usage limit");
    });
  });

  describe("for an agent paused until another day", () => {
    const at = new Date(new Date().setHours(9, 30, 0, 0) + 3 * 86_400_000);
    beforeEach(() => open({ sessions: [pausedAgent("one", { resetsAt: at.toISOString() })] }));

    test("says the day as well as the time", async () => {
      const day = at.toLocaleDateString("en-GB", { weekday: "short" });
      expect(await page.locator(`${agentTile("one")} .pause`).textContent()).toBe(`paused · usage limit, resets ${day} 09:30`);
    });
  });

  describe("for a paused agent in the Quiet fold", () => {
    beforeEach(async () => {
      await open({ sessions: [pausedAgent("one", { updatedAt: minutesAgo(600) })] });
      await page.locator("#agents .fold").click();
    });

    test("is still the one class paused", async () => {
      expect(await classes(agentTile("one"))).toEqual(["tile", "paused"]);
    });
  });

  describe("for a finished agent in the Quiet fold", () => {
    beforeEach(async () => {
      await open({ sessions: [finishedAgent("one", { updatedAt: minutesAgo(600) })] });
      await page.locator("#agents .fold").click();
    });

    test("is still the one class done", async () => {
      expect(await classes(agentTile("one"))).toEqual(["tile", "done"]);
    });

    test("still says DONE", async () => {
      expect(await page.locator(`${agentTile("one")} .badge`).textContent()).toBe("DONE");
    });
  });

  describe("for a working agent in the Quiet fold", () => {
    beforeEach(async () => {
      await open({ sessions: [agent("one", { updatedAt: minutesAgo(600) })] });
      await page.locator("#agents .fold").click();
    });

    test("is the one class quiet", async () => {
      expect(await classes(agentTile("one"))).toEqual(["tile", "quiet"]);
    });
  });
});

describe("a counter's colour", () => {
  beforeEach(() => open({ prs: [failing(1)] }));

  test("is your-move for Reviews", async () => {
    expect(await classes('#counters .counter:has-text("Reviews")')).toContain("tone-you");
  });

  test("is failing for CI red", async () => {
    expect(await classes('#counters .counter:has-text("CI red")')).toContain("tone-failing");
  });

  test("is ready for To merge", async () => {
    expect(await classes('#counters .counter:has-text("To merge")')).toContain("tone-ready");
  });

  test("is their-move for On reviewers", async () => {
    expect(await classes('#counters .counter:has-text("On reviewers")')).toContain("tone-them");
  });
});
