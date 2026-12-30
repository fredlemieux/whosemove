import { beforeEach, describe, expect, test } from "bun:test";
import { commandSessions, commandTickets, toCodeHost, toFeature, toSessions, toTickets, toWorktrees } from "../src/adapters/command";
import { fillTemplate } from "../src/adapters/exec";
import type { AdapterContext } from "../src/adapters/types";
import type { FeatureGraph, FeatureTicket, PullRequest } from "../src/types";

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

  describe("with a PR's comments", () => {
    let prs: PullRequest[];

    beforeEach(() => {
      const comments = [{ author: "sam-lee", at: "2026-12-01T10:00:00Z" }, { author: "coderabbitai", at: "2026-12-01T11:00:00Z", bot: true }];
      prs = toCodeHost({ myPrs: [{ repo: "acme/app", number: 1, title: "T", url: "u", branch: "b", comments }] }).myPrs;
    });

    test("keeps them, with who is a bot", () => {
      expect(prs[0]?.comments).toStrictEqual([{ author: "sam-lee", at: "2026-12-01T10:00:00Z" }, { author: "coderabbitai", at: "2026-12-01T11:00:00Z", bot: true }]);
    });
  });

  describe("with a PR without comments", () => {
    test("leaves them unknown", () => {
      expect(toCodeHost({ myPrs: [{ repo: "acme/app", number: 1, title: "T", url: "u", branch: "b" }] }).myPrs[0]?.comments).toBeUndefined();
    });
  });

  describe("when a PR's comment lacks its time", () => {
    test("throws naming the list", () => {
      const pr = { repo: "acme/app", number: 1, title: "T", url: "u", branch: "b", comments: [{ author: "sam-lee" }] };
      expect(() => toCodeHost({ myPrs: [pr] })).toThrow("codeHost.myPrs): item 0's comments");
    });
  });

  describe("when a PR's comment has a time that isn't one", () => {
    test("throws naming the list", () => {
      const pr = { repo: "acme/app", number: 1, title: "T", url: "u", branch: "b", comments: [{ author: "sam-lee", at: "yesterday" }] };
      expect(() => toCodeHost({ myPrs: [pr] })).toThrow("codeHost.myPrs): item 0's comments");
    });
  });

  describe("when a PR's comment says it's a bot with something other than true or false", () => {
    test("throws naming the list", () => {
      const pr = { repo: "acme/app", number: 1, title: "T", url: "u", branch: "b", comments: [{ author: "ci", at: "2026-12-01T10:00:00Z", bot: "yes" }] };
      expect(() => toCodeHost({ myPrs: [pr] })).toThrow("codeHost.myPrs): item 0's comments");
    });
  });

  describe("when a PR's comment has no author", () => {
    test("throws naming the list", () => {
      const pr = { repo: "acme/app", number: 1, title: "T", url: "u", branch: "b", comments: [{ author: "", at: "2026-12-01T10:00:00Z" }] };
      expect(() => toCodeHost({ myPrs: [pr] })).toThrow("codeHost.myPrs): item 0's comments");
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
  describe("with a ticket that has only the required fields", () => {
    test("fills empty status and url", () => {
      expect(toFeature({ tickets: [{ key: "CHK-1", title: "T" }], links: [] }).tickets[0]).toEqual({ key: "CHK-1", title: "T", status: "", statusCategory: "", url: "" });
    });
  });

  describe("with a ticket that has every optional field", () => {
    let full: FeatureTicket;
    let ticket: FeatureTicket | undefined;
    beforeEach(() => {
      full = {
        key: "CHK-2", title: "Pay", status: "In Progress", statusCategory: "indeterminate", url: "https://t/CHK-2",
        group: "Payments", outside: true, size: 3, station: "Verify", holds: [{ reason: "waiting on legal", url: "https://t/h" }], owner: "Kim",
      };
      ticket = toFeature({ tickets: [full], links: [] }).tickets[0];
    });

    test("passes them all through", () => {
      expect(ticket).toEqual(full);
    });
  });

  describe("with links", () => {
    test("keeps each blocker and what it blocks", () => {
      expect(toFeature({ tickets: [], links: [{ blocker: "CHK-1", blocked: "CHK-2" }] }).links).toEqual([{ blocker: "CHK-1", blocked: "CHK-2" }]);
    });
  });

  describe("without links", () => {
    test("has none", () => {
      expect(toFeature({ tickets: [] }).links).toEqual([]);
    });
  });

  describe("when the output is a list", () => {
    test("rejects it, saying the shape it expects", () => {
      expect(() => toFeature([])).toThrow("command (features): expected a JSON object { tickets, links }");
    });
  });

  describe("when tickets is missing", () => {
    test("rejects it", () => {
      expect(() => toFeature({ links: [] })).toThrow("command (features.tickets): expected a JSON array");
    });
  });

  describe("when a ticket lacks its key", () => {
    test("rejects it, naming the field and item", () => {
      expect(() => toFeature({ tickets: [{ title: "T" }] })).toThrow('command (features.tickets): item 0 needs "key" (string)');
    });
  });

  describe("when a link lacks its blocker", () => {
    test("rejects it, naming the field and item", () => {
      expect(() => toFeature({ tickets: [], links: [{ blocked: "CHK-2" }] })).toThrow('command (features.links): item 0 needs "blocker" (string)');
    });
  });

  describe("when a ticket's size isn't a number", () => {
    test("rejects it, naming the field and ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", size: "3" }] })).toThrow(`command (features.tickets): CHK-1's "size" isn't a number`);
    });
  });

  describe("when a ticket's status isn't a string", () => {
    test("rejects it, naming the field and ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", status: 3 }] })).toThrow(`command (features.tickets): CHK-1's "status" isn't a string`);
    });
  });

  describe("when a ticket's statusCategory isn't a string", () => {
    test("rejects it, naming the field and ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", statusCategory: { key: "done" } }] })).toThrow(`command (features.tickets): CHK-1's "statusCategory" isn't a string`);
    });
  });

  describe("when a ticket's url isn't a string", () => {
    test("rejects it, naming the field and ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", url: ["https://t"] }] })).toThrow(`command (features.tickets): CHK-1's "url" isn't a string`);
    });
  });

  describe("when a ticket's outside flag isn't true or false", () => {
    test("rejects it, naming the field and ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", outside: "yes" }] })).toThrow(`command (features.tickets): CHK-1's "outside" isn't a boolean`);
    });
  });

  describe("when a ticket's holds isn't a list", () => {
    test("rejects it, naming the ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", holds: "legal" }] })).toThrow("command (features.tickets): CHK-1 holds must be a list of { reason, url }");
    });
  });

  describe("when a hold has no reason", () => {
    test("rejects it, naming the ticket", () => {
      expect(() => toFeature({ tickets: [{ key: "CHK-1", title: "T", holds: [{ url: "https://t" }] }] })).toThrow("command (features.tickets): CHK-1 holds must be a list of { reason, url }");
    });
  });
});

describe("command tickets adapter reading a feature", () => {
  let graph: Omit<FeatureGraph, "name">;
  beforeEach(async () => {
    const a = commandTickets({ adapter: "command", run: `echo '{"tickets":[{"key":"CHK-1","title":"T","size":2}],"links":[]}'` });
    graph = await a.features!(ctx);
  });

  test("returns the tickets the command printed", () => {
    expect(graph.tickets.map((t) => t.size)).toEqual([2]);
  });

  describe("when the command prints something else", () => {
    test("rejects with a non-JSON error", async () => {
      await expect(commandTickets({ adapter: "command", run: "echo nope" }).features!(ctx)).rejects.toThrow("command printed non-JSON output: nope");
    });
  });
});
