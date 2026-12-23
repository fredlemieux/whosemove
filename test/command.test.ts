import { describe, expect, test } from "bun:test";
import { commandFeature, commandSessions, commandTickets, toCodeHost, toFeature, toSessions, toTickets, toWorktrees } from "../src/adapters/command";
import { fillTemplate } from "../src/adapters/exec";
import type { AdapterContext } from "../src/adapters/types";

const ctx: AdapterContext = { now: 0, env: { ...process.env, GREETING: "hi" } };

describe("toTickets", () => {
  describe("with the required fields only", () => {
    test("fills empty status and url", () => {
      expect(toTickets([{ key: "A-1", title: "T" }])[0]).toEqual({ key: "A-1", title: "T", status: "", statusCategory: "", url: "" });
    });
  });

  describe("when an item lacks a key", () => {
    test("throws naming the field and item", () => {
      expect(() => toTickets([{ title: "T" }])).toThrow(`item 0 needs "key"`);
    });
  });

  describe("when the output is not an array", () => {
    test("throws", () => {
      expect(() => toTickets({ key: "A-1" })).toThrow("expected a JSON array");
    });
  });
});

describe("toWorktrees", () => {
  test("defaults lastCommitAt to null", () => {
    expect(toWorktrees([{ repo: "r", path: "/p", branch: "b" }])[0]?.lastCommitAt).toBeNull();
  });
});

describe("toSessions", () => {
  test("treats a missing waiting flag as not waiting", () => {
    expect(toSessions([{ cwd: "/p" }])[0]?.waiting).toBe(false);
  });

  test("uses the directory as the title when none is given", () => {
    expect(toSessions([{ cwd: "/p" }])[0]?.title).toBe("/p");
  });
});

describe("toCodeHost", () => {
  describe("with only myPrs", () => {
    test("returns no review requests", () => {
      const pr = { repo: "o/r", number: 1, title: "T", url: "u", branch: "b" };
      expect(toCodeHost({ myPrs: [pr] }).reviewRequests).toEqual([]);
    });
  });

  describe("when a PR lacks a number", () => {
    test("throws naming the list", () => {
      expect(() => toCodeHost({ myPrs: [{ repo: "o/r", title: "T", url: "u", branch: "b" }] })).toThrow("codeHost.myPrs");
    });
  });
});

describe("fillTemplate", () => {
  test("shell-quotes substituted values", () => {
    expect(fillTemplate("cd {path}", { path: "it's here" })).toBe(`cd 'it'\\''s here'`);
  });

  test("leaves unknown placeholders alone", () => {
    expect(fillTemplate("x {other}", { path: "p" })).toBe("x {other}");
  });
});

describe("command tickets adapter", () => {
  describe("when the command prints valid JSON", () => {
    test("returns the tickets", async () => {
      const a = commandTickets({ adapter: "command", run: `echo '[{"key":"A-1","title":"T"}]'` });
      expect((await a.collect(ctx)).map((t) => t.key)).toEqual(["A-1"]);
    });
  });

  describe("when the command prints something else", () => {
    test("throws a non-JSON error", async () => {
      const a = commandTickets({ adapter: "command", run: "echo nope" });
      await expect(a.collect(ctx)).rejects.toThrow("non-JSON");
    });
  });

  describe("when the command fails", () => {
    test("rejects", async () => {
      const a = commandTickets({ adapter: "command", run: "exit 3" });
      await expect(a.collect(ctx)).rejects.toThrow("failed (3)");
    });
  });

  test("passes the adapter's environment to the command", async () => {
    const a = commandTickets({ adapter: "command", run: `printf '[{"key":"%s","title":"T"}]' "$GREETING"` });
    expect((await a.collect(ctx))[0]?.key).toBe("hi");
  });

  describe("without a run option", () => {
    test("throws when built", () => {
      expect(() => commandTickets({ adapter: "command" })).toThrow(`needs a "run"`);
    });
  });
});

describe("command sessions adapter", () => {
  describe("without focus or open templates", () => {
    test("offers no focus", () => {
      expect(commandSessions({ adapter: "command", run: "echo []" }).focus).toBeUndefined();
    });
  });

  describe("with a focus template", () => {
    test("offers focus", () => {
      expect(commandSessions({ adapter: "command", run: "echo []", focus: "true {ref}" }).focus).toBeDefined();
    });
  });
});

describe("toFeature", () => {
  describe("with the required fields only", () => {
    test("fills empty status and url", () => {
      expect(toFeature("F", { tickets: [{ key: "A-1", title: "T" }] }).tickets[0]).toEqual({ key: "A-1", title: "T", status: "", statusCategory: "", url: "" });
    });
  });

  describe("with a group and an outside ticket", () => {
    test("keeps both", () => {
      expect(toFeature("F", { tickets: [{ key: "A-1", title: "T", group: "G", outside: true }] }).tickets[0]).toMatchObject({ group: "G", outside: true });
    });
  });

  describe("with links", () => {
    test("keeps each blocker and what it blocks", () => {
      expect(toFeature("F", { links: [{ blocker: "A-1", blocked: "A-2" }] }).links).toEqual([{ blocker: "A-1", blocked: "A-2" }]);
    });
  });

  describe("when a link lacks its blocker", () => {
    test("rejects naming the field", () => {
      expect(() => toFeature("F", { links: [{ blocked: "A-2" }] })).toThrow('item 0 needs "blocker"');
    });
  });

  describe("when the output is a list", () => {
    test("rejects it", () => {
      expect(() => toFeature("F", [])).toThrow("expected a JSON object { tickets, links }");
    });
  });
});

describe("commandFeature", () => {
  test("names the feature from its config", async () => {
    const source = commandFeature({ adapter: "command", name: "Push", run: `echo '{"tickets":[]}'` });
    expect((await source.collect(ctx)).name).toBe("Push");
  });
});
