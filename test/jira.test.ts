import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { jiraAdapter, jiraFeature, mapFeature, mapIssues } from "../src/adapters/jira";
import type { FeatureGraph } from "../src/types";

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

const status = (name: string, key: string) => ({ name, statusCategory: { key } });
const blocks = (side: "inwardIssue" | "outwardIssue", issue: object, type = "Blocks") => ({ type: { name: type }, [side]: issue });
const ISSUES = [
  {
    key: "ABC-1",
    fields: {
      summary: "First", status: status("Done", "done"), parent: { key: "ABC-100", fields: { summary: "Epic" } },
      issuelinks: [blocks("outwardIssue", { key: "ABC-2" }), blocks("outwardIssue", { key: "ABC-3" }, "Relates")],
    },
  },
  {
    key: "ABC-2",
    fields: {
      summary: "Second", status: status("To Do", "new"),
      issuelinks: [
        blocks("inwardIssue", { key: "ABC-1", fields: { summary: "First", status: status("Done", "done") } }),
        blocks("inwardIssue", { key: "XYZ-9", fields: { summary: "Elsewhere", status: status("In Progress", "indeterminate") } }),
      ],
    },
  },
];

describe("mapFeature", () => {
  let graph: FeatureGraph;
  beforeEach(() => {
    graph = mapFeature("Push", ISSUES, "https://acme.atlassian.net/", { linkType: "blocks", groupBy: "parent" });
  });

  test("names the graph after the feature", () => {
    expect(graph.name).toBe("Push");
  });

  test("reads an outward link as this issue blocking the other", () => {
    expect(graph.links).toContainEqual({ blocker: "ABC-1", blocked: "ABC-2" });
  });

  test("reads an inward link as the other issue blocking this one", () => {
    expect(graph.links).toContainEqual({ blocker: "XYZ-9", blocked: "ABC-2" });
  });

  test("skips links of other types", () => {
    expect(graph.links.some((l) => l.blocked === "ABC-3")).toBe(false);
  });

  test("adds a blocker the search didn't return as an outside ticket", () => {
    expect(graph.tickets.find((t) => t.key === "XYZ-9")).toEqual({
      key: "XYZ-9", title: "Elsewhere", status: "In Progress", statusCategory: "indeterminate", url: "https://acme.atlassian.net/browse/XYZ-9", outside: true,
    });
  });

  test("doesn't add an issue the search returned as an outside ticket", () => {
    expect(graph.tickets.filter((t) => t.key === "ABC-1")).toHaveLength(1);
  });

  test("groups a ticket by the key of the groupBy field", () => {
    expect(graph.tickets[0]?.group).toBe("ABC-100");
  });

  test("leaves a ticket without that field ungrouped", () => {
    expect(graph.tickets[1]?.group).toBeUndefined();
  });
});

describe("jiraFeature", () => {
  describe("without a jql query", () => {
    test("refuses to build", () => {
      expect(() => jiraFeature({ adapter: "jira", name: "F" })).toThrow('a jira feature needs a "jql" query');
    });
  });

  describe("when the search comes back in pages", () => {
    const realFetch = globalThis.fetch;
    let urls: URL[];
    let graph: FeatureGraph;
    beforeEach(async () => {
      urls = [];
      const pages = [{ issues: [ISSUES[0]], nextPageToken: "p2", isLast: false }, { issues: [ISSUES[1]], isLast: true }];
      globalThis.fetch = (async (url: string) => {
        urls.push(new URL(url));
        return new Response(JSON.stringify(pages[urls.length - 1]));
      }) as unknown as typeof fetch;
      const source = jiraFeature({ adapter: "jira", name: "F", jql: "parent = ABC-100", baseUrl: "https://acme.atlassian.net", groupBy: "parent" });
      graph = await source.collect({ now: 0, env: { JIRA_EMAIL: "a@b", JIRA_API_TOKEN: "t" } });
    });
    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    test("reads every page", () => {
      expect(graph.tickets.filter((t) => !t.outside).map((t) => t.key)).toEqual(["ABC-1", "ABC-2"]);
    });

    test("asks for the next page with the token it was given", () => {
      expect(urls[1]?.searchParams.get("nextPageToken")).toBe("p2");
    });

    test("asks for the links and the groupBy field", () => {
      expect(urls[0]?.searchParams.get("fields")).toBe("summary,status,issuelinks,parent");
    });
  });
});
