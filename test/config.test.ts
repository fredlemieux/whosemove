import { describe, expect, test } from "bun:test";
import { buildAdapter } from "../src/adapters/registry";
import { approvalsFor, parseConfig, promptSwallowedBy } from "../src/config";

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

describe("parseConfig serve.quietAfterMinutes", () => {
  describe("when it's not set", () => {
    test("is an hour", () => {
      expect(parseConfig({}).serve.quietAfterMinutes).toBe(60);
    });
  });

  describe("when it's set", () => {
    test("is kept", () => {
      expect(parseConfig({ serve: { quietAfterMinutes: 240 } }).serve.quietAfterMinutes).toBe(240);
    });
  });

  describe("when it's not a positive number", () => {
    test("is refused", () => {
      expect(() => parseConfig({ serve: { quietAfterMinutes: 0 } })).toThrow("serve.quietAfterMinutes");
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

describe("promptSwallowedBy", () => {
  describe("when {prompt} follows --add-dir's value", () => {
    test("names --add-dir", () => {
      expect(promptSwallowedBy("claude --add-dir {worktree} {prompt}")).toBe("--add-dir");
    });
  });

  describe("when {prompt} comes first", () => {
    test("finds nothing", () => {
      expect(promptSwallowedBy("claude {prompt} --add-dir {worktree}")).toBeUndefined();
    });
  });

  describe("when -- separates the prompt", () => {
    test("finds nothing", () => {
      expect(promptSwallowedBy("claude --add-dir {worktree} -- {prompt}")).toBeUndefined();
    });
  });

  describe("when a single-value flag comes before {prompt}", () => {
    test("finds nothing", () => {
      expect(promptSwallowedBy("claude --model opus {prompt}")).toBeUndefined();
    });
  });

  describe("when the variadic flag uses = for its value", () => {
    test("finds nothing", () => {
      expect(promptSwallowedBy("claude --add-dir={worktree} {prompt}")).toBeUndefined();
    });
  });
});

describe("parseConfig with a prompt-swallowing agent command", () => {
  test("throws with the fix", () => {
    expect(() => parseConfig({ agent: { command: "claude --add-dir {worktree} {prompt}" } })).toThrow('claude {prompt} --add-dir {worktree}');
  });
});
