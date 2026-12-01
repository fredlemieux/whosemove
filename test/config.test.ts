import { describe, expect, test } from "bun:test";
import { buildAdapter } from "../src/adapters/registry";
import { approvalsFor, parseConfig } from "../src/config";

describe("parseConfig", () => {
  describe("with an empty object", () => {
    test("defaults tickets to none", () => {
      expect(parseConfig({}).tickets.adapter).toBe("none");
    });

    test("defaults the code host to github", () => {
      expect(parseConfig({}).codeHost.adapter).toBe("github");
    });
  });

  describe("for session launching, with an empty object", () => {
    test("defaults the agent to claude with the prompt", () => {
      expect(parseConfig({}).agent.command).toBe("claude {prompt}");
    });

    test("defaults to no checkout", () => {
      expect(parseConfig({}).checkout.strategy).toBe("none");
    });

    test("ships a review playbook", () => {
      expect(parseConfig({}).playbooks.review).toContain("{url}");
    });
  });

  describe("with one playbook overridden", () => {
    test("keeps the other defaults", () => {
      expect(parseConfig({ playbooks: { review: "/code-review {url}" } }).playbooks.changes).toContain("{url}");
    });
  });

  describe("with an unknown checkout strategy", () => {
    test("throws listing the valid ones", () => {
      expect(() => parseConfig({ checkout: { strategy: "clone" } })).toThrow("none, worktree or command");
    });
  });

  describe("with the command strategy but no run line", () => {
    test("throws", () => {
      expect(() => parseConfig({ checkout: { strategy: "command" } })).toThrow("checkout.run");
    });
  });

  describe("with the old repos/tracker format", () => {
    test("throws a migration hint", () => {
      expect(() => parseConfig({ repos: {}, tracker: { type: "none" } })).toThrow("old format");
    });
  });

  describe("when a port has no adapter name", () => {
    test("throws naming the port", () => {
      expect(() => parseConfig({ tickets: { jql: "x" } })).toThrow(`"tickets" needs an "adapter"`);
    });
  });
});

describe("buildAdapter", () => {
  describe("with an unknown adapter", () => {
    test("lists the available ones", () => {
      expect(() => buildAdapter("tickets", { adapter: "linear" })).toThrow("Available: jira, command, none");
    });
  });

  describe("with tickets: none", () => {
    test("collects nothing", async () => {
      expect(await buildAdapter("tickets", { adapter: "none" }).collect({ now: 0, env: {} })).toEqual([]);
    });
  });
});

describe("approvalsFor", () => {
  test("defaults to one approval", () => {
    expect(approvalsFor(parseConfig({}), "acme/app")).toBe(1);
  });

  test("uses a repo's own setting", () => {
    expect(approvalsFor(parseConfig({ requiredApprovals: { "acme/app": 2 } }), "acme/app")).toBe(2);
  });

  test("falls back to the * setting", () => {
    expect(approvalsFor(parseConfig({ requiredApprovals: { "*": 3 } }), "acme/other")).toBe(3);
  });
});
