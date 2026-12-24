import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { featureFields, flagHold, jiraAdapter, mapFeature, mapIssues } from "../src/adapters/jira";
import type { FeatureGraph, FeatureTicket, Hold } from "../src/types";

const RESPONSE = {
  issues: [{ key: "ABC-1", fields: { summary: "Do it", status: { name: "In Progress", statusCategory: { key: "indeterminate" } } } }],
};

describe("mapIssues", () => {
  test("maps the summary to the title", () => {
    expect(mapIssues(RESPONSE, "https://acme.atlassian.net")[0]?.title).toBe("Do it");
  });

  test("maps the status category key", () => {
    expect(mapIssues(RESPONSE, "https://acme.atlassian.net")[0]?.statusCategory).toBe("indeterminate");
  });

  test("builds the browse URL without a double slash", () => {
    expect(mapIssues(RESPONSE, "https://acme.atlassian.net/")[0]?.url).toBe("https://acme.atlassian.net/browse/ABC-1");
  });

  test("returns nothing for a response without issues", () => {
    expect(mapIssues({}, "https://x")).toEqual([]);
  });
});

describe("jiraAdapter", () => {
  describe("with a configured baseUrl", () => {
    test("exposes the browse prefix", () => {
      expect(jiraAdapter({ adapter: "jira", baseUrl: "https://acme.atlassian.net/" }).browseUrl).toBe("https://acme.atlassian.net/browse");
    });
  });

  describe("when the token variable is unset", () => {
    test("rejects naming the mapped variable", async () => {
      const a = jiraAdapter({ adapter: "jira", baseUrl: "https://x", env: { token: "ACME_TOKEN" } });
      await expect(a.collect({ now: 0, env: { JIRA_EMAIL: "a@b" } })).rejects.toThrow("ACME_TOKEN");
    });
  });
});

const SITE = "https://acme.atlassian.net";
const status = (name: string, key: string) => ({ name, statusCategory: { key } });
const link = (side: "inwardIssue" | "outwardIssue", issue: object, type = "Blocks") => ({ type: { name: type }, [side]: issue });
const epic = { key: "CHK-100", fields: { summary: "Payments", issuetype: { name: "Epic", hierarchyLevel: 1 } } };
const ISSUES = [
  {
    key: "CHK-1",
    fields: {
      summary: "First", status: status("Done", "done"), parent: epic, assignee: { displayName: "Kim Lee" }, customfield_10016: 3,
      issuelinks: [link("outwardIssue", { key: "CHK-2" }), link("outwardIssue", { key: "CHK-3" }, "Relates")],
    },
  },
  {
    key: "CHK-2",
    fields: {
      summary: "Second", status: status("To Do", "new"), customfield_10021: [{ value: "Impediment" }],
      parent: { key: "CHK-1", fields: { summary: "First", issuetype: { name: "Story", hierarchyLevel: 0 } } },
      issuelinks: [
        link("inwardIssue", { key: "CHK-1", fields: { summary: "First", status: status("Done", "done") } }),
        link("inwardIssue", { key: "OPS-9", fields: { summary: "Elsewhere", status: status("In Progress", "indeterminate") } }),
      ],
    },
  },
];
const FIELDS = { size: "customfield_10016", flagged: "customfield_10021" };

describe("mapFeature", () => {
  let graph: Omit<FeatureGraph, "name">;
  let ticket: (key: string) => FeatureTicket | undefined;
  beforeEach(() => {
    const holds = new Map<string, Hold>([["CHK-2", { reason: "waiting on legal", url: `${SITE}/browse/CHK-2?focusedCommentId=7` }]]);
    graph = mapFeature(ISSUES, `${SITE}/`, { linkType: "blocks", fields: FIELDS, holds });
    ticket = (key) => graph.tickets.find((t) => t.key === key);
  });

  describe("links", () => {
    test("reads an outward link as this issue blocking the other", () => {
      expect(graph.links).toContainEqual({ blocker: "CHK-1", blocked: "CHK-2" });
    });

    test("reads an inward (is blocked by) link as the other issue blocking this one", () => {
      expect(graph.links).toContainEqual({ blocker: "OPS-9", blocked: "CHK-2" });
    });

    test("skips links of other types", () => {
      expect(graph.links.some((l) => l.blocked === "CHK-3")).toBe(false);
    });
  });

  describe("blockers", () => {
    test("adds one the query didn't return as an outside ticket", () => {
      expect(ticket("OPS-9")).toEqual({
        key: "OPS-9", title: "Elsewhere", status: "In Progress", statusCategory: "indeterminate", url: `${SITE}/browse/OPS-9`, outside: true,
      });
    });

    test("doesn't add one the query returned as an outside ticket", () => {
      expect(graph.tickets.filter((t) => t.key === "CHK-1")).toHaveLength(1);
    });
  });

  describe("group", () => {
    test("is the parent epic's summary", () => {
      expect(ticket("CHK-1")?.group).toBe("Payments");
    });

    test("is left out when the parent isn't an epic", () => {
      expect(ticket("CHK-2")?.group).toBeUndefined();
    });
  });

  describe("size", () => {
    test("comes from the size field", () => {
      expect(ticket("CHK-1")?.size).toBe(3);
    });

    test("is left out when the field is empty", () => {
      expect(ticket("CHK-2")?.size).toBeUndefined();
    });
  });

  describe("holds", () => {
    test("hold a flagged ticket for its flag comment's reason", () => {
      expect(ticket("CHK-2")?.holds).toEqual([{ reason: "waiting on legal", url: `${SITE}/browse/CHK-2?focusedCommentId=7` }]);
    });

    test("are left out on a ticket that isn't flagged", () => {
      expect(ticket("CHK-1")?.holds).toBeUndefined();
    });
  });

  describe("a flagged ticket with no flag comment", () => {
    test("is held as flagged", () => {
      const g = mapFeature([ISSUES[1]], SITE, { linkType: "Blocks", fields: FIELDS });
      expect(g.tickets[0]?.holds).toEqual([{ reason: "flagged" }]);
    });
  });

  describe("owner", () => {
    test("is the assignee's display name", () => {
      expect(ticket("CHK-1")?.owner).toBe("Kim Lee");
    });

    test("is left out when nobody is assigned", () => {
      expect(ticket("CHK-2")?.owner).toBeUndefined();
    });
  });
});

describe("featureFields", () => {
  const fields = [
    { id: "summary", name: "Summary" },
    { id: "customfield_10016", name: "Story Points" },
    { id: "customfield_10021", name: "Flagged" },
  ];

  test("finds the field named Story Points for the size", () => {
    expect(featureFields(fields).size).toBe("customfield_10016");
  });

  test("uses the sizeField option over the field named Story Points", () => {
    expect(featureFields(fields, "customfield_20000").size).toBe("customfield_20000");
  });

  test("finds the Flagged field", () => {
    expect(featureFields(fields).flagged).toBe("customfield_10021");
  });

  test("leaves the size out when there's no Story Points field", () => {
    expect(featureFields([]).size).toBeUndefined();
  });
});

const adf = (...paragraphs: object[][]) => ({ type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) });
const text = (t: string) => ({ type: "text", text: t });
const flagOn = { type: "emoji", attrs: { shortName: ":flag_on:" } };
const flagOff = { type: "emoji", attrs: { shortName: ":flag_off:" } };
const hardBreak = { type: "hardBreak" };
const mention = (name: string) => ({ type: "mention", attrs: { id: "abc", text: name } });

describe("flagHold", () => {
  const browse = `${SITE}/browse/CHK-2`;

  describe("when the latest flag comment gives a reason", () => {
    let hold: Hold;
    beforeEach(() => {
      hold = flagHold([
        { id: "9", body: adf([text("Any news?")]) },
        { id: "7", body: adf([flagOn, text(" Flag added")], [text("Waiting on")], [text("legal sign-off")]) },
        { id: "3", body: adf([flagOn, text(" Flag added")], [text("An older reason")]) },
      ], browse);
    });

    test("gives that reason", () => {
      expect(hold.reason).toBe("Waiting on legal sign-off");
    });

    test("links to that comment", () => {
      expect(hold.url).toBe(`${browse}?focusedCommentId=7`);
    });
  });

  describe("when the flag comment gives no reason", () => {
    test("says it's flagged", () => {
      expect(flagHold([{ id: "7", body: adf([flagOn, text(" Flag added")]) }], browse).reason).toBe("flagged");
    });
  });

  describe("when the latest flag comment removed an earlier flag", () => {
    test("says it's flagged, not the old reason", () => {
      const comments = [{ id: "8", body: adf([flagOff, text(" Flag removed")]) }, { id: "7", body: adf([flagOn, text(" Flag added")], [text("Old")]) }];
      expect(flagHold(comments, browse).reason).toBe("flagged");
    });
  });

  describe("when there are no flag comments", () => {
    test("says it's flagged, with no link", () => {
      expect(flagHold([{ id: "1", body: adf([text("Hello")]) }], browse)).toEqual({ reason: "flagged" });
    });
  });

  describe("with a line break in the reason", () => {
    test("keeps the words on either side apart", () => {
      expect(flagHold([{ id: "7", body: adf([flagOn, text(" Flag added")], [text("Waiting on"), hardBreak, text("legal")]) }], browse).reason).toBe("Waiting on legal");
    });
  });

  describe("with a mention in the reason", () => {
    test("names the person mentioned", () => {
      expect(flagHold([{ id: "7", body: adf([flagOn, text(" Flag added")], [text("Waiting on "), mention("@Kim Lee")]) }], browse).reason).toBe("Waiting on @Kim Lee");
    });
  });

  describe("with the reason in a bullet list", () => {
    test("keeps one item's words apart from the next", () => {
      const items = ["Legal", "Design"].map((t) => ({ type: "listItem", content: [{ type: "paragraph", content: [text(t)] }] }));
      const body = { type: "doc", content: [{ type: "paragraph", content: [flagOn, text(" Flag added")] }, { type: "bulletList", content: items }] };
      expect(flagHold([{ id: "7", body }], browse).reason).toBe("Legal Design");
    });
  });

  describe("with a heading in a panel in the reason", () => {
    test("keeps the heading apart from the text under it", () => {
      const panel = { type: "panel", content: [{ type: "heading", content: [text("Blocked")] }, { type: "paragraph", content: [text("on legal")] }] };
      const body = { type: "doc", content: [{ type: "paragraph", content: [flagOn, text(" Flag added")] }, panel] };
      expect(flagHold([{ id: "7", body }], browse).reason).toBe("Blocked on legal");
    });
  });

  describe("with a link card in the reason", () => {
    test("gives the link's address", () => {
      const card = { type: "inlineCard", attrs: { url: "https://example.com/spec" } };
      expect(flagHold([{ id: "7", body: adf([flagOn, text(" Flag added")], [text("See "), card]) }], browse).reason).toBe("See https://example.com/spec");
    });
  });

  describe("when a later comment only talks about a flag", () => {
    test("isn't taken for a flag comment", () => {
      const comments = [{ id: "9", body: adf([text("Flag removed after the call, I think")]) }, { id: "7", body: adf([flagOn, text(" Flag added")], [text("Waiting on legal")]) }];
      expect(flagHold(comments, browse).reason).toBe("Waiting on legal");
    });
  });

  describe("with a plain-text comment body", () => {
    test("reads its reason", () => {
      expect(flagHold([{ id: "7", body: "(flag) Flag added\n\nWaiting on legal" }], browse).reason).toBe("Waiting on legal");
    });
  });
});

describe("jira adapter reading a feature", () => {
  const realFetch = globalThis.fetch;
  const ctx = { now: 0, env: { JIRA_EMAIL: "a@b", JIRA_API_TOKEN: "t" } };
  let requests: { url: URL; method: string }[];
  let pages: object[];
  let fieldsFail: boolean;
  let commentsInFlight: number;
  let mostCommentsInFlight: number;
  let commentsRefusedFor: string | undefined;

  beforeEach(() => {
    requests = [];
    fieldsFail = false;
    commentsInFlight = 0;
    mostCommentsInFlight = 0;
    commentsRefusedFor = undefined;
    pages = [{ issues: [ISSUES[0]], nextPageToken: "p2", isLast: false }, { issues: [ISSUES[1]], isLast: true }];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      requests.push({ url, method: init?.method ?? "GET" });
      if (url.pathname === "/rest/api/3/field") {
        if (fieldsFail) return new Response("try later", { status: 503 });
        return Response.json([{ id: "customfield_10016", name: "Story Points" }, { id: "customfield_10021", name: "Flagged" }]);
      }
      if (url.pathname === "/rest/api/3/search/jql") {
        const n = requests.filter((r) => r.url.pathname === url.pathname).length - 1;
        return Response.json(pages[n % pages.length]);
      }
      if (/^\/rest\/api\/3\/issue\/[^/]+\/comment$/.test(url.pathname)) {
        if (commentsRefusedFor && url.pathname.includes(`/${commentsRefusedFor}/`)) return new Response("forbidden", { status: 403 });
        mostCommentsInFlight = Math.max(mostCommentsInFlight, ++commentsInFlight);
        await Bun.sleep(5);
        commentsInFlight--;
        return Response.json({ comments: [{ id: "7", body: adf([flagOn, text(" Flag added")], [text("Waiting on legal")]) }] });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const adapter = (over: Record<string, unknown> = {}) => jiraAdapter({ adapter: "jira", baseUrl: SITE, jql: "parent = CHK-100", ...over });
  const read = (over: Record<string, unknown> = {}) => adapter(over).features!(ctx);
  const searches = () => requests.filter((r) => r.url.pathname === "/rest/api/3/search/jql");
  const fieldLookups = () => requests.filter((r) => r.url.pathname === "/rest/api/3/field").length;

  describe("when the search comes back in pages", () => {
    let graph: Omit<FeatureGraph, "name">;
    beforeEach(async () => {
      graph = await read();
    });

    test("reads every page", () => {
      expect(graph.tickets.filter((t) => !t.outside).map((t) => t.key)).toEqual(["CHK-1", "CHK-2"]);
    });

    test("asks for the next page with the token it was given", () => {
      expect(searches()[1]?.url.searchParams.get("nextPageToken")).toBe("p2");
    });

    test("searches with the feature's query", () => {
      expect(searches()[0]?.url.searchParams.get("jql")).toBe("parent = CHK-100");
    });

    test("asks for the links, parent, assignee, size and flag fields", () => {
      expect(searches()[0]?.url.searchParams.get("fields")).toBe("summary,status,issuelinks,parent,assignee,customfield_10016,customfield_10021");
    });

    test("reads the flag comment of a flagged ticket", () => {
      expect(graph.tickets.find((t) => t.key === "CHK-2")?.holds?.[0]?.reason).toBe("Waiting on legal");
    });

    test("reads no comments for a ticket that isn't flagged", () => {
      expect(requests.some((r) => r.url.pathname.includes("/CHK-1/comment"))).toBe(false);
    });

    test("only ever reads: every request is a GET", () => {
      expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    });
  });

  describe("with many flagged tickets", () => {
    beforeEach(async () => {
      const flagged = (n: number) => ({ key: `CHK-${n}`, fields: { summary: `T${n}`, status: status("To Do", "new"), customfield_10021: [{ value: "Impediment" }] } });
      pages = [{ issues: [1, 2, 3, 4, 5, 6, 7, 8].map(flagged), isLast: true }];
      await read();
    });

    test("reads at most four comment threads at a time", () => {
      expect(mostCommentsInFlight).toBe(4);
    });
  });

  describe("when one flagged ticket's comments can't be read", () => {
    let graph: Omit<FeatureGraph, "name">;
    beforeEach(async () => {
      const flagged = (n: number) => ({ key: `CHK-${n}`, fields: { summary: `T${n}`, status: status("To Do", "new"), customfield_10021: [{ value: "Impediment" }] } });
      pages = [{ issues: [1, 2].map(flagged), isLast: true }];
      commentsRefusedFor = "CHK-1";
      graph = await read();
    });

    test("holds that ticket as just flagged", () => {
      expect(graph.tickets.find((t) => t.key === "CHK-1")?.holds).toEqual([{ reason: "flagged" }]);
    });

    test("still reads the other ticket's reason", () => {
      expect(graph.tickets.find((t) => t.key === "CHK-2")?.holds?.[0]?.reason).toBe("Waiting on legal");
    });
  });

  describe("read twice by the same adapter", () => {
    beforeEach(async () => {
      const a = adapter();
      await a.features!(ctx);
      await a.features!(ctx);
    });

    test("looks up the size and flag fields once", () => {
      expect(fieldLookups()).toBe(1);
    });
  });

  describe("when the field lookup fails once", () => {
    beforeEach(async () => {
      const a = adapter();
      fieldsFail = true;
      await a.features!(ctx).catch(() => {});
      fieldsFail = false;
      await a.features!(ctx);
    });

    test("looks the fields up again on the next read", () => {
      expect(fieldLookups()).toBe(2);
    });
  });

  describe("with a sizeField option", () => {
    test("asks for that field for the size", async () => {
      await read({ sizeField: "customfield_20000" });
      expect(searches()[0]?.url.searchParams.get("fields")).toContain("customfield_20000");
    });
  });

  describe("without a jql query", () => {
    test("rejects, saying it needs one", async () => {
      await expect(read({ jql: undefined })).rejects.toThrow('a jira factory needs a "jql" query');
    });
  });

  describe("when Jira refuses the search", () => {
    test("rejects with Jira's status", async () => {
      globalThis.fetch = (async (input: string) =>
        new URL(input).pathname === "/rest/api/3/field" ? Response.json([]) : new Response("bad jql", { status: 400 })) as unknown as typeof fetch;
      await expect(read()).rejects.toThrow("Jira 400: bad jql");
    });
  });
});
