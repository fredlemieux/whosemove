import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { focusView } from "../src/focus";
import { renderBoard, renderNext } from "../src/render";
import type { Snapshot } from "../src/types";
import { focusSnapshot, RULES } from "./fixtures/focus";

const CLI = join(import.meta.dir, "../src/cli.ts");

describe("renderNext with a focus", () => {
  let whole: Snapshot;
  let out: string;
  beforeEach(() => {
    whole = focusSnapshot();
    out = renderNext(focusView(whole, RULES, "side"), false, { name: "side", whole });
  });

  test("says which focus it shows", () => {
    expect(out).toContain("Needs you · 1 · focus side");
  });

  test("numbers a need as the whole list does, so work go <n> finds it", () => {
    expect(out).toMatch(/^ {2}4 {2}💬 AGENT +Seed trays/m);
  });

  test("says how many needs other focuses have", () => {
    expect(out).toContain("+ 4 hidden in other focuses");
  });
});

describe("renderNext without a focus", () => {
  test("says nothing about other focuses", () => {
    expect(renderNext(focusSnapshot(), false)).not.toContain("other focuses");
  });
});

describe("renderBoard with a focus", () => {
  let out: string;
  beforeEach(() => {
    out = renderBoard(focusView(focusSnapshot(), RULES, "work"));
  });

  test("lists the focus's items", () => {
    expect(out).toContain("SHOP-1");
  });

  test("leaves out other focuses' items", () => {
    expect(out).not.toContain("seed-trays");
  });
});

describe("work --focus", () => {
  let env: Record<string, string>;
  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), "work-focus-"));
    const config = join(dir, "config.json");
    const cache = join(dir, "status.json");
    writeFileSync(config, JSON.stringify({
      worktrees: { adapter: "git", repos: { shop: "/dev/shop", "garden-shed": "/dev/garden-shed" } },
      codeHost: { adapter: "none" },
      focus: { work: { repos: ["acme/*", "shop"], tickets: true }, side: ["hobbit/*", "garden-shed"], personal: { noRepo: true } },
    }));
    // A fresh cache stands in for a read, so nothing is collected.
    writeFileSync(cache, JSON.stringify(focusSnapshot()));
    env = { ...process.env, WORK_CONFIG: config, WORK_CACHE: cache, WORK_NO_UPDATE_CHECK: "1" } as Record<string, string>;
  });

  const work = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", CLI, ...args], { env });
    return { out: p.stdout.toString(), err: p.stderr.toString(), code: p.exitCode };
  };

  describe("on work next", () => {
    test("lists only the focus's needs", () => {
      expect(work("next", "--focus", "side").out).not.toContain("SHOP-1");
    });

    test("lists the focus's own need", () => {
      expect(work("next", "--focus", "side").out).toContain("Seed trays");
    });
  });

  describe("on work board", () => {
    test("lists only the focus's items", () => {
      expect(work("board", "--focus", "side").out).not.toContain("SHOP-1");
    });
  });

  describe("on work status --json", () => {
    test("prints the focus's snapshot", () => {
      expect((JSON.parse(work("status", "--json", "--focus", "personal").out) as Snapshot).sessions.map((s) => s.title)).toEqual(["Reading list"]);
    });
  });

  describe("with a focus the config doesn't have", () => {
    test("fails naming the ones there are", () => {
      expect(work("next", "--focus", "hobbies").err).toContain("configured: work, side, personal");
    });
  });

  describe("with no name after it", () => {
    test("fails saying it takes one", () => {
      expect(work("next", "--focus").err).toContain("--focus takes a focus's name");
    });
  });

  describe("with another flag after it", () => {
    test("fails saying it takes a name", () => {
      expect(work("next", "--focus", "--refresh").err).toContain("--focus takes a focus's name");
    });
  });
});
