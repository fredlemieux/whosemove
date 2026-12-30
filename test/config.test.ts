import { beforeEach, describe, expect, test } from "bun:test";
import { buildAdapter } from "../src/adapters/registry";
import { approvalsFor, type FeatureConfig, parseConfig, parseFeatures, promptSwallowedBy } from "../src/config";
import type { Focus } from "../src/focus";
import type { Station } from "../src/types";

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

describe("parseConfig serve.orbit", () => {
  describe("when it's not set", () => {
    test("is off", () => {
      expect(parseConfig({}).serve.orbit).toBe(false);
    });
  });

  describe("when it's turned on", () => {
    test("is on", () => {
      expect(parseConfig({ serve: { orbit: true } }).serve.orbit).toBe(true);
    });
  });

  describe("when it's not true or false", () => {
    test("is refused", () => {
      expect(() => parseConfig({ serve: { orbit: "yes" } })).toThrow("serve.orbit");
    });
  });
});

describe("buildAdapter", () => {
  describe("with an unknown adapter", () => {
    test("lists the available ones", () => {
      expect(() => buildAdapter("tickets", { adapter: "linear" })).toThrow("Available: jira, shortcut, command, none");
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

describe("parseFeatures", () => {
  let tickets: Record<string, unknown> & { adapter: string };
  beforeEach(() => {
    tickets = { adapter: "jira", baseUrl: "https://acme.atlassian.net", envFile: "~/.jira.env", env: { token: "ACME_TOKEN" }, jql: "assignee = me" };
  });

  describe("when none are configured", () => {
    test("returns no factories", () => {
      expect(parseFeatures(undefined, tickets)).toEqual([]);
    });
  });

  describe("when features isn't a list", () => {
    test("rejects it", () => {
      expect(() => parseFeatures({}, tickets)).toThrow('Config "features" must be a list');
    });
  });

  describe("for a factory with only a name and an adapter", () => {
    let factory: FeatureConfig;
    beforeEach(() => {
      factory = parseFeatures([{ name: "Checkout v2", adapter: "command", run: "x" }], tickets)[0]!;
    });

    test("reads it every five minutes", () => {
      expect(factory.refreshSeconds).toBe(300);
    });

    test("leaves its stations to the default", () => {
      expect(factory.stations).toBeUndefined();
    });
  });

  describe("for a factory on the same adapter as the tickets port", () => {
    let factory: FeatureConfig;
    beforeEach(() => {
      factory = parseFeatures([{ name: "Checkout v2", adapter: "jira", jql: "parent = CHK-1" }], tickets)[0]!;
    });

    test("takes the tickets port's baseUrl", () => {
      expect(factory.baseUrl).toBe("https://acme.atlassian.net");
    });

    test("takes the tickets port's envFile", () => {
      expect(factory.envFile).toBe("~/.jira.env");
    });

    test("takes the tickets port's env names", () => {
      expect(factory.env).toEqual({ token: "ACME_TOKEN" });
    });

    test("keeps its own query, not the tickets port's", () => {
      expect(factory.jql).toBe("parent = CHK-1");
    });
  });

  describe("for a factory with its own connection on the tickets port's adapter", () => {
    test("keeps its own baseUrl", () => {
      expect(parseFeatures([{ name: "F", adapter: "jira", baseUrl: "https://other" }], tickets)[0]?.baseUrl).toBe("https://other");
    });
  });

  describe("for a factory on another adapter", () => {
    test("takes nothing from the tickets port", () => {
      expect(parseFeatures([{ name: "F", adapter: "command", run: "x" }], tickets)[0]?.baseUrl).toBeUndefined();
    });
  });

  describe("when a factory has no name", () => {
    test("rejects it by position", () => {
      expect(() => parseFeatures([{ adapter: "jira" }], tickets)).toThrow('Factory 1 in "features" needs a "name"');
    });
  });

  describe("when a factory's name is blank", () => {
    test("rejects it by position", () => {
      expect(() => parseFeatures([{ name: "  ", adapter: "jira" }], tickets)).toThrow('Factory 1 in "features" needs a "name"');
    });
  });

  describe("when a factory has no adapter", () => {
    test("rejects it by name", () => {
      expect(() => parseFeatures([{ name: "F" }], tickets)).toThrow('Factory "F" needs an "adapter" name');
    });
  });

  describe("when two factories share a name", () => {
    test("rejects them", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira" }, { name: "F", adapter: "jira" }], tickets)).toThrow('Two factories are named "F"');
    });
  });

  describe("with its own refreshSeconds", () => {
    test("keeps it", () => {
      expect(parseFeatures([{ name: "F", adapter: "jira", refreshSeconds: 120 }], tickets)[0]?.refreshSeconds).toBe(120);
    });
  });

  describe("with refreshSeconds at the minimum", () => {
    test("keeps it", () => {
      expect(parseFeatures([{ name: "F", adapter: "jira", refreshSeconds: 30 }], tickets)[0]?.refreshSeconds).toBe(30);
    });
  });

  describe("when refreshSeconds is under 30", () => {
    test("rejects it, saying the minimum", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", refreshSeconds: 29 }], tickets)).toThrow('Factory "F": refreshSeconds must be a number of seconds, at least 30 (got 29)');
    });
  });

  describe("when refreshSeconds isn't a number", () => {
    test("rejects it", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", refreshSeconds: "60" }], tickets)).toThrow('Factory "F": refreshSeconds must be a number of seconds, at least 30 (got "60")');
    });
  });

  describe("when a factory isn't an object", () => {
    test("rejects it by position", () => {
      expect(() => parseFeatures(["Checkout v2"], tickets)).toThrow('Factory 1 in "features" needs a "name"');
    });
  });

  describe("with a station carrying a key whosemove doesn't know", () => {
    test("leaves that key out", () => {
      expect(parseFeatures([{ name: "F", adapter: "jira", stations: [{ name: "Build", colour: "red" }] }], tickets)[0]?.stations).toEqual([{ name: "Build" }]);
    });
  });

  describe("with stations", () => {
    test("keeps them in order", () => {
      const stations: Station[] = [{ name: "Build", signals: ["worktree"] }, { name: "Approve", gate: true, signals: ["review"] }, { name: "Proof" }];
      expect(parseFeatures([{ name: "F", adapter: "jira", stations }], tickets)[0]?.stations).toEqual(stations);
    });
  });

  describe("when stations isn't a list", () => {
    test("rejects it", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", stations: {} }], tickets)).toThrow('Factory "F": stations must be a list');
    });
  });

  describe("when a station has no name", () => {
    test("rejects it by position", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", stations: [{ gate: true }] }], tickets)).toThrow('Factory "F": station 1 needs a "name"');
    });
  });

  describe("when two stations share a name", () => {
    test("rejects them", () => {
      const stations = [{ name: "Build" }, { name: "Build" }];
      expect(() => parseFeatures([{ name: "F", adapter: "jira", stations }], tickets)).toThrow('Factory "F": two stations are named "Build"');
    });
  });

  describe("when a station's gate isn't true or false", () => {
    test("rejects it", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", stations: [{ name: "Approve", gate: "yes" }] }], tickets)).toThrow('Factory "F": station "Approve" has a gate that isn\'t true or false');
    });
  });

  describe("when a station's signals isn't a list", () => {
    test("rejects it", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", stations: [{ name: "Build", signals: "worktree" }] }], tickets)).toThrow('Factory "F": station "Build" signals must be a list');
    });
  });

  describe("when a station has an unknown signal", () => {
    test("rejects it, listing the known ones", () => {
      expect(() => parseFeatures([{ name: "F", adapter: "jira", stations: [{ name: "Build", signals: ["deployed"] }] }], tickets)).toThrow('Factory "F": station "Build" has an unknown signal "deployed" (known: worktree, pr, review, approved)');
    });
  });
});

describe("parseConfig features", () => {
  describe("when it's not set", () => {
    test("has no factories", () => {
      expect(parseConfig({}).features).toEqual([]);
    });
  });

  describe("with a factory on the tickets port's adapter", () => {
    test("fills its connection from the tickets port", () => {
      const cfg = parseConfig({ tickets: { adapter: "jira", baseUrl: "https://acme.atlassian.net" }, features: [{ name: "F", adapter: "jira", jql: "x" }] });
      expect(cfg.features[0]?.baseUrl).toBe("https://acme.atlassian.net");
    });
  });
});

describe("parseConfig focus", () => {
  describe("when it's not set", () => {
    test("has no focuses", () => {
      expect(parseConfig({}).focus).toEqual([]);
    });
  });

  describe("with a list of repos", () => {
    let focus: Focus[];
    beforeEach(() => {
      focus = parseConfig({ focus: { work: ["acme/*", "shop"], side: ["garden-shed"] } }).focus;
    });

    test("keeps the focuses in config order", () => {
      expect(focus.map((f) => f.name)).toEqual(["work", "side"]);
    });

    test("takes the list as its repos", () => {
      expect(focus[0]!.repos).toEqual(["acme/*", "shop"]);
    });

    test("claims neither repo-less things nor tickets", () => {
      expect([focus[0]!.noRepo, focus[0]!.tickets]).toEqual([false, false]);
    });
  });

  describe("with the object form", () => {
    let focus: Focus;
    beforeEach(() => {
      focus = parseConfig({ focus: { work: { repos: ["acme/*"], tickets: true } } }).focus[0]!;
    });

    test("takes its repos", () => {
      expect(focus.repos).toEqual(["acme/*"]);
    });

    test("takes its tickets flag", () => {
      expect(focus.tickets).toBe(true);
    });
  });

  describe("with noRepo alone", () => {
    test("is a focus with no repos", () => {
      expect(parseConfig({ focus: { personal: { noRepo: true } } }).focus[0]).toEqual({ name: "personal", repos: [], noRepo: true, tickets: false });
    });
  });

  describe("when it isn't an object", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: ["acme/*"] })).toThrow(`"focus" must be an object of named focuses`);
    });
  });

  describe("with a focus that's neither a list nor an object", () => {
    test("is refused naming it", () => {
      expect(() => parseConfig({ focus: { work: "acme/*" } })).toThrow(`Focus "work": must be a list of repos`);
    });
  });

  describe("with an unknown key", () => {
    test("is refused listing the known ones", () => {
      expect(() => parseConfig({ focus: { work: { repo: ["acme/*"] } } })).toThrow("known: repos, noRepo, tickets");
    });
  });

  describe("with a repo that has two slashes", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { work: ["acme/shop/web"] } })).toThrow(`"acme/shop/web" isn't a repo`);
    });
  });

  describe("with a repo that isn't text", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { work: [7] } })).toThrow("7 isn't a repo");
    });
  });

  describe("with noRepo that isn't true or false", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { personal: { noRepo: "yes" } } })).toThrow("noRepo must be true or false");
    });
  });

  describe("with tickets that isn't true or false", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { work: { tickets: 1 } } })).toThrow("tickets must be true or false");
    });
  });

  describe("with a focus named All", () => {
    test("is refused, since the switcher's All has that name", () => {
      expect(() => parseConfig({ focus: { all: ["acme/*"] } })).toThrow(`"all" is taken`);
    });
  });

  describe("with a focus that claims nothing", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { work: [] } })).toThrow(`Focus "work": claims nothing`);
    });
  });

  describe("with a factory that names a focus", () => {
    test("keeps it as a list", () => {
      const cfg = parseConfig({ focus: { work: ["acme/*"] }, features: [{ name: "Checkout", adapter: "command", run: "x", focus: "work" }] });
      expect(cfg.features[0]!.focus).toEqual(["work"]);
    });
  });

  describe("with a factory that names a focus the config doesn't have", () => {
    test("is refused naming the ones there are", () => {
      expect(() => parseConfig({ focus: { work: ["acme/*"] }, features: [{ name: "Checkout", adapter: "command", run: "x", focus: "side" }] }))
        .toThrow(`Factory "Checkout": no focus called "side" (configured: work)`);
    });
  });

  describe("with a factory whose focus isn't a name", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { work: ["acme/*"] }, features: [{ name: "Checkout", adapter: "command", run: "x", focus: 3 }] }))
        .toThrow(`Factory "Checkout": focus must be a focus's name`);
    });
  });

  describe("with serve.focus naming a focus", () => {
    test("keeps it", () => {
      expect(parseConfig({ focus: { work: ["acme/*"] }, serve: { focus: "work" } }).serve.focus).toBe("work");
    });
  });

  describe("with serve.focus naming no focus", () => {
    test("is refused", () => {
      expect(() => parseConfig({ focus: { work: ["acme/*"] }, serve: { focus: "side" } })).toThrow(`serve.focus: no focus called "side"`);
    });
  });
});
