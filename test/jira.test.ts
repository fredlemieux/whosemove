import { describe, expect, test } from "bun:test";
import { jiraAdapter, mapIssues } from "../src/adapters/jira";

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
