import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mapStories, outsideBlockerIds, shortcutAdapter, workflowStates, type State } from "../src/adapters/shortcut";
import { parseConfig } from "../src/config";
import { keyFor } from "../src/engine";
import type { FeatureGraph, FeatureTicket } from "../src/types";

// Made-up workspace: one workflow, two epics, a few stories.
const WORKFLOWS = [
  {
    id: 1, name: "Delivery",
    states: [
      { id: 9, name: "Someday", type: "backlog" },
      { id: 10, name: "Backlog", type: "unstarted" },
      { id: 11, name: "Building", type: "started" },
      { id: 12, name: "Ready to Ship", type: "started" },
      { id: 13, name: "Shipped", type: "done" },
    ],
  },
];
const blocks = (subject: number, object: number) => ({ verb: "blocks", subject_id: subject, object_id: object });
const relates = (subject: number, object: number) => ({ verb: "relates to", subject_id: subject, object_id: object });
const story = (id: number, over: object = {}) => ({
  id, name: `Story ${id}`, app_url: `https://app.shortcut.com/acme/story/${id}`, workflow_state_id: 10, epic_id: 21,
  estimate: null, archived: false, story_links: [], ...over,
});
const STORIES = [
  story(101, { name: "Lay the pipes", workflow_state_id: 13, estimate: 3, story_links: [blocks(101, 102)] }),
  story(102, {
    epic_id: 22, workflow_state_id: 11,
    story_links: [blocks(101, 102), blocks(900, 102), blocks(103, 102), relates(102, 104)],
  }),
  story(103, { archived: true, story_links: [blocks(103, 102)] }),
  story(104, { workflow_state_id: 12, story_links: [relates(102, 104)] }),
];
const OUTSIDE = story(900, { name: "Elsewhere", epic_id: 99, workflow_state_id: 11 });
const EPICS = new Map([[21, "Plumbing"], [22, "Wiring"]]);

describe("workflowStates", () => {
  let states: Map<number, State>;
  beforeEach(() => {
    states = workflowStates(WORKFLOWS);
  });

  test("keeps each state's name", () => {
    expect(states.get(11)?.name).toBe("Building");
  });

  test("reads an unstarted state as new", () => {
    expect(states.get(10)?.category).toBe("new");
  });

  test("reads a started state as in progress", () => {
    expect(states.get(12)?.category).toBe("indeterminate");
  });

  test("reads a done state as done", () => {
    expect(states.get(13)?.category).toBe("done");
  });

  test("reads a backlog state as new", () => {
    expect(states.get(9)?.category).toBe("new");
  });
});

describe("mapStories", () => {
  let graph: Omit<FeatureGraph, "name">;
  let ticket: (key: string) => FeatureTicket | undefined;
  beforeEach(() => {
    graph = mapStories(STORIES, { states: workflowStates(WORKFLOWS), epics: EPICS, outside: [OUTSIDE] });
    ticket = (key) => graph.tickets.find((t) => t.key === key);
  });

  describe("a story", () => {
    test("is keyed sc-<id>", () => {
      expect(ticket("sc-101")).toBeDefined();
    });

    test("takes its name as the title", () => {
      expect(ticket("sc-101")?.title).toBe("Lay the pipes");
    });

    test("links to its page in Shortcut", () => {
      expect(ticket("sc-101")?.url).toBe("https://app.shortcut.com/acme/story/101");
    });

    test("takes its workflow state's name as the status", () => {
      expect(ticket("sc-102")?.status).toBe("Building");
    });

    test("is grouped by its epic's name", () => {
      expect(ticket("sc-102")?.group).toBe("Wiring");
    });

    test("is sized by its estimate", () => {
      expect(ticket("sc-101")?.size).toBe(3);
    });

    test("has no size without an estimate", () => {
      expect(ticket("sc-102")?.size).toBeUndefined();
    });
  });

  describe("a story in no epic", () => {
    test("has no group", () => {
      const lone = mapStories([story(150, { epic_id: null })], { states: workflowStates(WORKFLOWS), epics: EPICS });
      expect(lone.tickets[0]?.group).toBeUndefined();
    });
  });

  describe("a story in a workflow state that wasn't read", () => {
    test("has an empty status", () => {
      const odd = mapStories([story(151, { workflow_state_id: 999 })], { states: workflowStates(WORKFLOWS), epics: EPICS });
      expect(odd.tickets[0]?.status).toBe("");
    });
  });

  describe("status category", () => {
    test("is done in a done-type state", () => {
      expect(ticket("sc-101")?.statusCategory).toBe("done");
    });

    test("isn't done in a started state, however late in the workflow", () => {
      expect(ticket("sc-104")?.statusCategory).toBe("indeterminate");
    });
  });

  describe("links", () => {
    test("reads a blocks link as its subject blocking its object", () => {
      expect(graph.links).toContainEqual({ blocker: "sc-101", blocked: "sc-102" });
    });

    test("ignores other kinds of link", () => {
      expect(graph.links.some((l) => l.blocker === "sc-102" || l.blocked === "sc-104")).toBe(false);
    });
  });

  describe("an archived story", () => {
    test("is left out", () => {
      expect(ticket("sc-103")).toBeUndefined();
    });

    test("blocks nothing", () => {
      expect(graph.links.some((l) => l.blocker === "sc-103")).toBe(false);
    });
  });

  describe("a blocker the feature didn't select", () => {
    test("is an outside ticket", () => {
      expect(ticket("sc-900")?.outside).toBe(true);
    });

    test("keeps its status", () => {
      expect(ticket("sc-900")?.status).toBe("Building");
    });

    test("still blocks the story", () => {
      expect(graph.links).toContainEqual({ blocker: "sc-900", blocked: "sc-102" });
    });
  });
});

describe("mapStories with more links on a story than its own list carries", () => {
  // Shortcut can return a story with only its first 10 links; each link is also listed on the story at its other end.
  const BLOCKED = Array.from({ length: 12 }, (_, i) => 511 + i);
  let graph: Omit<FeatureGraph, "name">;
  beforeEach(() => {
    const hub = story(501, { story_links: BLOCKED.slice(0, 10).map((id) => blocks(501, id)) });
    const blocked = BLOCKED.map((id) => story(id, { story_links: [blocks(501, id)] }));
    graph = mapStories([hub, ...blocked], { states: workflowStates(WORKFLOWS), epics: EPICS });
  });

  test("takes the links its list left off from the stories at their other end", () => {
    expect([...new Set(graph.links.filter((l) => l.blocker === "sc-501").map((l) => l.blocked))].sort()).toEqual(BLOCKED.map((id) => `sc-${id}`).sort());
  });
});

describe("mapStories with an archived outside blocker", () => {
  let graph: Omit<FeatureGraph, "name">;
  beforeEach(() => {
    graph = mapStories([STORIES[1]!], { states: workflowStates(WORKFLOWS), epics: EPICS, outside: [{ ...OUTSIDE, archived: true }] });
  });

  test("leaves the blocker out", () => {
    expect(graph.tickets.some((t) => t.key === "sc-900")).toBe(false);
  });

  test("leaves its link out", () => {
    expect(graph.links.some((l) => l.blocker === "sc-900")).toBe(false);
  });
});

describe("outsideBlockerIds", () => {
  test("lists the blockers the stories didn't include, once each", () => {
    expect(outsideBlockerIds(STORIES)).toEqual([900]);
  });

  test("ignores the blockers of an archived story", () => {
    expect(outsideBlockerIds([story(1, { archived: true, story_links: [blocks(800, 1)] })])).toEqual([]);
  });
});

describe("shortcut adapter reading a feature", () => {
  const realFetch = globalThis.fetch;
  const ctx = { now: 0, env: { SHORTCUT_API_TOKEN: "test-token" } };
  let requests: { url: URL; method: string; token: string | null }[];
  let outsideRefused: boolean;
  let workflowsStatus: number;

  beforeEach(() => {
    requests = [];
    outsideRefused = false;
    workflowsStatus = 200;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      requests.push({ url, method: init?.method ?? "GET", token: new Headers(init?.headers).get("Shortcut-Token") });
      const path = url.pathname.replace("/api/v3/", "");
      if (path === "workflows") return workflowsStatus === 200 ? Response.json(WORKFLOWS) : new Response("Unauthorized", { status: workflowsStatus });
      if (path === "objectives/7/epics") return Response.json([{ id: 21, name: "Plumbing" }, { id: 22, name: "Wiring" }, { id: 23, name: "Old", archived: true }]);
      if (path === "objectives/8/epics") return Response.json([{ id: 22 }]);
      if (path === "epics/23/stories") return Response.json([story(301, { epic_id: 23 })]);
      if (path === "epics/21") return Response.json({ id: 21, name: "Plumbing" });
      if (path === "epics/22") return Response.json({ id: 22, name: "Wiring" });
      if (path === "epics/21/stories") return Response.json(STORIES.filter((s) => s.epic_id === 21));
      if (path === "epics/22/stories") return Response.json(STORIES.filter((s) => s.epic_id === 22));
      if (path === "stories/900") return outsideRefused ? new Response("not found", { status: 404 }) : Response.json(OUTSIDE);
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const read = (over: Record<string, unknown> = { objective: 7 }) => shortcutAdapter({ adapter: "shortcut", ...over }).features!(ctx);
  const paths = () => requests.map((r) => r.url.pathname);

  describe("by objective", () => {
    let graph: Omit<FeatureGraph, "name">;
    beforeEach(async () => {
      graph = await read();
    });

    test("reads the objective's epics", () => {
      expect(paths()).toContain("/api/v3/objectives/7/epics");
    });

    test("reads every epic's stories", () => {
      expect(graph.tickets.filter((t) => !t.outside).map((t) => t.key).sort()).toEqual(["sc-101", "sc-102", "sc-104"]);
    });

    test("groups by the names the objective gave", () => {
      expect(graph.tickets.find((t) => t.key === "sc-101")?.group).toBe("Plumbing");
    });

    test("leaves out an archived epic's stories", () => {
      expect(graph.tickets.some((t) => t.key === "sc-301")).toBe(false);
    });

    test("doesn't read an archived epic's stories", () => {
      expect(paths()).not.toContain("/api/v3/epics/23/stories");
    });

    test("reads a blocker outside the epics on its own", () => {
      expect(graph.tickets.find((t) => t.key === "sc-900")?.title).toBe("Elsewhere");
    });

    test("sends the token in the Shortcut-Token header", () => {
      expect(requests.every((r) => r.token === "test-token")).toBe(true);
    });

    test("only ever reads: every request is a GET", () => {
      expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    });
  });

  describe("by a list of epics", () => {
    let graph: Omit<FeatureGraph, "name">;
    beforeEach(async () => {
      graph = await read({ epics: [22] });
    });

    test("reads each listed epic for its name", () => {
      expect(graph.tickets.find((t) => t.key === "sc-102")?.group).toBe("Wiring");
    });

    test("reads only the listed epics' stories", () => {
      expect(paths()).not.toContain("/api/v3/epics/21/stories");
    });
  });

  describe("when an outside blocker can't be read", () => {
    let graph: Omit<FeatureGraph, "name">;
    beforeEach(async () => {
      outsideRefused = true;
      graph = await read();
    });

    test("still reads the feature's own stories", () => {
      expect(graph.tickets.filter((t) => !t.outside)).toHaveLength(3);
    });

    test("keeps the blocker's link for whosemove to stand in for", () => {
      expect(graph.links).toContainEqual({ blocker: "sc-900", blocked: "sc-102" });
    });
  });

  describe("when Shortcut refuses the token", () => {
    test("rejects with Shortcut's status", async () => {
      workflowsStatus = 401;
      await expect(read()).rejects.toThrow("Shortcut 401 reading workflows");
    });
  });

  describe("without an objective or epics", () => {
    test("rejects, saying what it needs", async () => {
      await expect(read({})).rejects.toThrow('needs an "objective" id or a list of "epics" ids');
    });
  });

  describe("with an epic that has no name", () => {
    test("groups its stories under Epic <id>", async () => {
      const graph = await read({ objective: 8 });
      expect(graph.tickets.find((t) => t.key === "sc-102")?.group).toBe("Epic 22");
    });
  });

  describe("with an epic id that isn't a number", () => {
    test("rejects, saying what it needs", async () => {
      await expect(read({ epics: ["22"] })).rejects.toThrow('needs an "objective" id or a list of "epics" ids');
    });
  });

  describe("with both an objective and epics", () => {
    test("rejects, saying to pick one", async () => {
      await expect(read({ objective: 7, epics: [21] })).rejects.toThrow('takes an "objective" or "epics", not both');
    });
  });

  describe("when the token variable is unset", () => {
    test("rejects naming the mapped variable", async () => {
      const a = shortcutAdapter({ adapter: "shortcut", objective: 7, env: { token: "ACME_SC_TOKEN" } });
      await expect(a.features!(ctx)).rejects.toThrow("ACME_SC_TOKEN");
    });
  });
});

describe("shortcut adapter as the tickets port", () => {
  test("refuses, saying it only reads factories", async () => {
    const a = shortcutAdapter({ adapter: "shortcut", epics: [22] });
    await expect(a.collect({ now: 0, env: { SHORTCUT_API_TOKEN: "t" } })).rejects.toThrow("only reads factories");
  });
});

describe("keyPattern for Shortcut branches", () => {
  let DEFAULT: RegExp;
  let WITH_SHORTCUT: RegExp;
  beforeEach(() => {
    DEFAULT = new RegExp(parseConfig({}).keyPattern);
    // The pattern the shortcut docs tell you to paste into config.json, read from the docs themselves.
    const documented = readFileSync(new URL("../docs/ADAPTERS.md", import.meta.url), "utf-8").match(/"keyPattern": ("[^`]+")/);
    WITH_SHORTCUT = new RegExp(JSON.parse(documented![1]!));
  });

  describe("the default pattern", () => {
    test("leaves an sc- branch ad hoc", () => {
      expect(keyFor("sc-123/add-login", DEFAULT).kind).toBe("adhoc");
    });
  });

  describe("the pattern with sc-<id> added", () => {
    test("ties sc-<id>/<slug> to its story", () => {
      expect(keyFor("sc-123/add-login", WITH_SHORTCUT).key).toBe("sc-123");
    });

    test("ties an owner-prefixed sc- branch to its story", () => {
      expect(keyFor("fred/sc-123/add-login", WITH_SHORTCUT).key).toBe("sc-123");
    });

    test("still ties a Jira branch to its ticket", () => {
      expect(keyFor("ai/DEV-42-fix-it", WITH_SHORTCUT).key).toBe("DEV-42");
    });

    test("leaves a branch with neither ad hoc", () => {
      expect(keyFor("spike/try-it", WITH_SHORTCUT).kind).toBe("adhoc");
    });
  });
});
