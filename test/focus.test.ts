import { beforeEach, describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config";
import { claims, type Focus, findFocus, focusRules, focusView, repoMatches } from "../src/focus";
import type { Snapshot } from "../src/types";
import { focusSnapshot, RULES } from "./fixtures/focus";

const focus = (over: Partial<Focus>): Focus => ({ name: "f", repos: [], noRepo: false, tickets: false, ...over });

describe("repoMatches", () => {
  describe("an owner glob", () => {
    test("matches a code-host repo of that owner", () => {
      expect(repoMatches("acme/*", "acme/shop")).toBe(true);
    });

    test("doesn't match another owner's repo", () => {
      expect(repoMatches("acme/*", "hobbit/shop")).toBe(false);
    });

    test("ignores case, as the code host does", () => {
      expect(repoMatches("Acme/*", "acme/Shop")).toBe(true);
    });

    test("doesn't match a local repo's bare name", () => {
      expect(repoMatches("acme/*", "shop")).toBe(false);
    });
  });

  describe("a bare name", () => {
    test("matches the local repo of that name", () => {
      expect(repoMatches("garden-shed", "garden-shed")).toBe(true);
    });

    test("doesn't match a code-host repo with that name", () => {
      expect(repoMatches("garden-shed", "hobbit/garden-shed")).toBe(false);
    });

    test("doesn't match a longer name it starts", () => {
      expect(repoMatches("garden", "garden-shed")).toBe(false);
    });
  });

  describe("a glob within a name", () => {
    test("matches the names it fits", () => {
      expect(repoMatches("garden-*", "garden-shed")).toBe(true);
    });

    test("takes a dot literally", () => {
      expect(repoMatches("a.b", "axb")).toBe(false);
    });
  });
});

describe("claims", () => {
  describe("a focus with repos", () => {
    let f: Focus;
    beforeEach(() => {
      f = focus({ repos: ["acme/*"] });
    });

    test("claims a thing tied to a matching repo", () => {
      expect(claims(f, { repos: ["hobbit/x", "acme/shop"], ticket: false })).toBe(true);
    });

    test("doesn't claim a thing tied to no repo", () => {
      expect(claims(f, { repos: [], ticket: false })).toBe(false);
    });

    test("doesn't claim a ticket with no repo yet", () => {
      expect(claims(f, { repos: [], ticket: true })).toBe(false);
    });
  });

  describe("a noRepo focus", () => {
    let f: Focus;
    beforeEach(() => {
      f = focus({ noRepo: true });
    });

    test("claims a thing tied to no repo", () => {
      expect(claims(f, { repos: [], ticket: false })).toBe(true);
    });

    test("doesn't claim a ticket with no repo yet", () => {
      expect(claims(f, { repos: [], ticket: true })).toBe(false);
    });

    test("doesn't claim a thing tied to a repo", () => {
      expect(claims(f, { repos: ["acme/shop"], ticket: false })).toBe(false);
    });
  });

  describe("a focus that claims tickets", () => {
    let f: Focus;
    beforeEach(() => {
      f = focus({ tickets: true });
    });

    test("claims a ticket with no repo yet", () => {
      expect(claims(f, { repos: [], ticket: true })).toBe(true);
    });

    test("doesn't claim a ticket already tied to a repo it doesn't list", () => {
      expect(claims(f, { repos: ["hobbit/garden-shed"], ticket: true })).toBe(false);
    });
  });
});

describe("focusView", () => {
  let snap: Snapshot;
  beforeEach(() => {
    snap = focusSnapshot();
  });

  describe("on the work focus (acme/*, shop, tickets)", () => {
    let view: Snapshot;
    beforeEach(() => {
      view = focusView(snap, RULES, "work");
    });

    test("keeps the item with an Acme PR", () => {
      expect(view.items.map((i) => i.key)).toContain("SHOP-1");
    });

    test("keeps the ticket nobody has started", () => {
      expect(view.items.map((i) => i.key)).toContain("SHOP-2");
    });

    test("leaves out the side project's item", () => {
      expect(view.items.map((i) => i.key)).not.toContain("seed-trays");
    });

    test("keeps only its own PRs", () => {
      expect(view.myPrs.map((p) => p.pr.number)).toEqual([11]);
    });

    test("keeps the review asked for on an Acme repo", () => {
      expect(view.reviewRequests.map((p) => p.number)).toEqual([7]);
    });

    test("keeps the needs of its own PRs, reviews and agents", () => {
      expect(view.needs.map((n) => `${n.kind}:${n.itemKey}`)).toEqual(["review:BILL-9", "ci:SHOP-1", "agent:SHOP-1"]);
    });

    test("keeps the agent in a worktree of its repo", () => {
      expect(view.sessions.map((s) => s.title)).toEqual(["Basket totals"]);
    });

    test("keeps the factory whose ticket has an Acme PR", () => {
      expect(view.features.map((f) => f.name)).toContain("Checkout");
    });

    test("keeps the factory nobody has started, since it claims tickets", () => {
      expect(view.features.map((f) => f.name)).toContain("Allotment");
    });

    test("keeps every error", () => {
      expect(focusView({ ...snap, errors: ["tickets (jira): down"] }, RULES, "work").errors).toEqual(["tickets (jira): down"]);
    });
  });

  describe("on the side focus (hobbit/*, garden-shed)", () => {
    let view: Snapshot;
    beforeEach(() => {
      view = focusView(snap, RULES, "side");
    });

    test("keeps the agent in the repo's own checkout", () => {
      expect(view.sessions.map((s) => s.title)).toEqual(["Seed trays"]);
    });

    test("keeps that agent's need", () => {
      expect(view.needs.map((n) => n.itemKey)).toEqual(["Seed trays"]);
    });

    test("leaves out the ticket nobody has started, since it doesn't claim tickets", () => {
      expect(view.items.map((i) => i.key)).toEqual(["seed-trays"]);
    });

    test("leaves out a factory with no ticket in its repos", () => {
      expect(view.features).toEqual([]);
    });
  });

  describe("on the personal focus (noRepo)", () => {
    let view: Snapshot;
    beforeEach(() => {
      view = focusView(snap, RULES, "personal");
    });

    test("keeps the agent working outside every repo", () => {
      expect(view.sessions.map((s) => s.title)).toEqual(["Reading list"]);
    });

    test("leaves out every PR", () => {
      expect(view.myPrs).toEqual([]);
    });
  });

  describe("with a factory that names its focus", () => {
    test("shows it in that focus, whatever its tickets' repos", () => {
      expect(focusView(snap, { ...RULES, features: { Checkout: ["side"] } }, "side").features.map((f) => f.name)).toEqual(["Checkout"]);
    });

    test("leaves it out of the focus its repos would give", () => {
      expect(focusView(snap, { ...RULES, features: { Checkout: ["side"] } }, "work").features.map((f) => f.name)).toEqual(["Allotment"]);
    });
  });

  describe("with a focus the rules don't have", () => {
    test("throws naming the ones there are", () => {
      expect(() => focusView(snap, RULES, "hobbies")).toThrow("configured: work, side, personal");
    });
  });
});

describe("findFocus", () => {
  describe("with no focuses configured", () => {
    test("says the config has no focus block", () => {
      expect(() => findFocus([], "work")).toThrow(`no "focus" block`);
    });
  });
});

describe("focusRules", () => {
  describe("from a config with git repos and a factory that names its focus", () => {
    let rules: ReturnType<typeof focusRules>;
    beforeEach(() => {
      rules = focusRules(parseConfig({
        worktrees: { adapter: "git", repos: { shop: "/dev/shop" } },
        focus: { work: ["acme/*"] },
        features: [{ name: "Checkout", adapter: "command", run: "x", focus: "work" }],
      }));
    });

    test("ties each local repo to its folder", () => {
      expect(rules.roots).toEqual({ shop: "/dev/shop" });
    });

    test("keeps the factory's own focus", () => {
      expect(rules.features).toEqual({ Checkout: ["work"] });
    });

    test("keeps the focuses in config order", () => {
      expect(rules.focuses.map((f) => f.name)).toEqual(["work"]);
    });
  });
});
