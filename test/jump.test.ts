import { describe, expect, test } from "bun:test";
import { describeJump, jumpFor } from "../src/launch/jump";
import type { Need } from "../src/types";

const need = (target: Need["target"]): Need => ({ kind: "review", priority: 1, itemKey: "ABC-1", summary: "s", detail: "d", links: {}, target });
const both = { focus: true, open: true };
const neither = { focus: false, open: false };

describe("jumpFor", () => {
  describe("a need with a URL", () => {
    test("opens the URL", () => {
      expect(jumpFor(need({ type: "url", url: "https://gh/1" }), both)).toEqual({ action: "open-url", url: "https://gh/1" });
    });
  });

  describe("a need in a session", () => {
    const target: Need["target"] = { type: "workspace", ref: "workspace:3", cwd: "/w", surface: "s-1" };

    test("focuses the session's tab when the adapter can focus", () => {
      expect(jumpFor(need(target), both)).toEqual({ action: "focus-session", ref: "workspace:3", surface: "s-1" });
    });

    test("falls back to cd when the adapter can't focus", () => {
      expect(jumpFor(need(target), neither)).toEqual({ action: "cd", dir: "/w" });
    });
  });

  describe("a need in a desktop app's session", () => {
    const url = "conductor://workspace?id=00000000-1111-2222-3333-444444444444";
    const target: Need["target"] = { type: "workspace", ref: "", cwd: "/c/oslo", url };

    test("opens the app's link", () => {
      expect(jumpFor(need(target), both)).toEqual({ action: "open-url", url });
    });

    describe("with a link no app builds", () => {
      test("doesn't open it", () => {
        expect(jumpFor(need({ ...target, url: "https://evil.example" }), both)).toEqual({ action: "cd", dir: "/c/oslo" });
      });
    });
  });

  describe("a need for a worktree", () => {
    const target: Need["target"] = { type: "worktree", path: "/wt/abc", name: "ABC-1" };

    test("opens a session there when the adapter can open one", () => {
      expect(jumpFor(need(target), both)).toEqual({ action: "open-worktree", path: "/wt/abc", name: "ABC-1" });
    });

    test("falls back to cd when the adapter can't open one", () => {
      expect(jumpFor(need(target), neither)).toEqual({ action: "cd", dir: "/wt/abc" });
    });
  });

  describe("a session with no directory and an adapter that can't focus", () => {
    test("says there is nowhere to go", () => {
      expect(jumpFor(need({ type: "workspace", ref: "w:1" }), neither).action).toBe("none");
    });
  });
});

describe("describeJump", () => {
  test("names the URL it opens", () => {
    expect(describeJump({ action: "open-url", url: "https://gh/1" })).toContain("https://gh/1");
  });
});
