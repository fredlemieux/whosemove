import { beforeEach, describe, expect, test } from "bun:test";
import type { SessionState } from "../src/session-state";
import { activateCommand, agentInForeground, windowOf, tabTtys, type CmuxNotification, cleanTitle, liveStates, mergeSessions, parseCreatedRef, tabTitles, waitingWorkspaces } from "../src/adapters/cmux";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const HOUR = 3_600_000;
const RECENT = 24 * HOUR;

const note = (over: Partial<CmuxNotification> = {}): CmuxNotification => ({
  workspace_id: "ws-1",
  created_at: "2026-11-30T11:00:00Z",
  is_read: false,
  subtitle: "Waiting",
  body: "Claude is waiting for your input",
  ...over,
});

describe("waitingWorkspaces", () => {
  describe("when the latest notification is an unread wait", () => {
    test("counts the workspace as waiting", () => {
      expect(waitingWorkspaces([note()], NOW, RECENT).has("ws-1")).toBe(true);
    });
  });

  describe("when a recent wait has been marked read without a reply", () => {
    test("still counts the workspace as waiting", () => {
      expect(waitingWorkspaces([note({ is_read: true })], NOW, RECENT).has("ws-1")).toBe(true);
    });
  });

  describe("when a read wait is older than the recency window", () => {
    test("drops the workspace", () => {
      const old = note({ is_read: true, created_at: "2026-11-20T11:00:00Z" });
      expect(waitingWorkspaces([old], NOW, RECENT).has("ws-1")).toBe(false);
    });
  });

  describe("when an old wait is still unread", () => {
    test("keeps the workspace", () => {
      const old = note({ created_at: "2026-11-20T11:00:00Z" });
      expect(waitingWorkspaces([old], NOW, RECENT).has("ws-1")).toBe(true);
    });
  });

  describe("when a newer non-wait notification follows a wait", () => {
    let notes: CmuxNotification[];

    beforeEach(() => {
      notes = [
        note({ created_at: "2026-11-30T09:00:00Z" }),
        note({ created_at: "2026-11-30T10:00:00Z", subtitle: "Completed in .claude", body: "Done" }),
      ];
    });

    test("uses the latest notification and drops the workspace", () => {
      expect(waitingWorkspaces(notes, NOW, RECENT).has("ws-1")).toBe(false);
    });
  });
});

describe("liveStates", () => {
  const asking = (sessionId: string, surfaceId?: string) => ({ sessionId, state: "asking" as const, cwd: "/w", updatedAt: "2026-11-30T11:00:00Z", ...(surfaceId ? { surfaceId } : {}) });
  const tabs = new Map([["sf-open", "Fix CI"]]);

  test("keeps an agent whose tab is open", () => {
    expect(liveStates([asking("a", "sf-open")], tabs)).toHaveLength(1);
  });

  test("drops an agent whose tab was closed", () => {
    expect(liveStates([asking("a", "sf-closed")], tabs)).toEqual([]);
  });

  test("keeps an agent outside cmux", () => {
    expect(liveStates([asking("a")], tabs)).toHaveLength(1);
  });

  test("keeps everything when the tabs couldn't be listed", () => {
    expect(liveStates([asking("a", "sf-closed")], null)).toHaveLength(1);
  });
});

describe("mergeSessions", () => {
  const cmux = [
    { workspaceRef: "workspace:1", workspaceId: "ws-1", title: "DEV-1 tab", cwd: "/home", waiting: true, source: "cmux" as const },
    { workspaceRef: "workspace:2", workspaceId: "ws-2", title: "Other", cwd: "/home", waiting: true, source: "cmux" as const },
  ];
  const hook = [{ sessionId: "s", state: "finished" as const, cwd: "/wt/DEV-1", workspaceId: "ws-1", updatedAt: "2026-11-30T11:00:00Z" }];

  test("lets hook state override cmux's guess for the same workspace", () => {
    const working = [{ ...hook[0]!, state: "working" as const }];
    expect(mergeSessions(cmux, working).find((s) => s.workspaceId === "ws-1")?.waiting).toBe(false);
  });

  describe("an agent that finished its turn", () => {
    test("is waiting when cmux says its workspace needs input", () => {
      expect(mergeSessions(cmux, hook).find((s) => s.workspaceId === "ws-1")?.waiting).toBe(true);
    });

    test("is not waiting when cmux doesn't say so", () => {
      const quiet = cmux.map((s) => ({ ...s, waiting: false }));
      expect(mergeSessions(quiet, hook).find((s) => s.workspaceId === "ws-1")?.waiting).toBe(false);
    });

    test("is not waiting when it has no workspace", () => {
      const outside = [{ ...hook[0]!, workspaceId: undefined }];
      expect(mergeSessions(cmux, outside).find((s) => s.hookSessionId === "s")?.waiting).toBe(false);
    });
  });

  test("passes on the hook's state", () => {
    expect(mergeSessions(cmux, hook).find((s) => s.workspaceId === "ws-1")?.state).toBe("finished");
  });

  test("passes on the agent's own session id", () => {
    expect(mergeSessions(cmux, hook).find((s) => s.workspaceId === "ws-1")?.hookSessionId).toBe("s");
  });

  test("passes on when that state began", () => {
    expect(mergeSessions(cmux, hook).find((s) => s.workspaceId === "ws-1")?.updatedAt).toBe("2026-11-30T11:00:00Z");
  });

  test("passes on the folder its transcript is in", () => {
    const started = [{ ...hook[0]!, project: "-wt" }];
    expect(mergeSessions(cmux, started).find((s) => s.workspaceId === "ws-1")?.project).toBe("-wt");
  });

  test("uses the hook's real cwd", () => {
    expect(mergeSessions(cmux, hook).find((s) => s.workspaceId === "ws-1")?.cwd).toBe("/wt/DEV-1");
  });

  test("keeps the cmux fallback for workspaces without hook state", () => {
    expect(mergeSessions(cmux, hook).find((s) => s.workspaceId === "ws-2")?.waiting).toBe(true);
  });

  test("labels a blocked session as needing permission", () => {
    const blocked = [{ ...hook[0]!, state: "blocked" as const }];
    expect(mergeSessions(cmux, blocked)[0]?.question).toBe("needs permission");
  });
});

describe("mergeSessions with an agent paused on a usage limit", () => {
  // cmux flags the workspace as needing input, as it does when a turn ends.
  const cmux = [{ workspaceRef: "workspace:1", workspaceId: "ws-1", title: "DEV-1 tab", cwd: "/home", waiting: true, source: "cmux" as const }];
  const RESETS = "2026-11-30T22:00:00.000Z";
  let paused: SessionState;

  beforeEach(() => {
    paused = { sessionId: "s", state: "paused", resetsAt: RESETS, cwd: "/wt/DEV-1", workspaceId: "ws-1", updatedAt: "2026-11-30T11:00:00Z" };
  });

  describe("before the limit resets", () => {
    test("is not waiting on you, whatever cmux says", () => {
      expect(mergeSessions(cmux, [paused], new Map(), NOW)[0]?.waiting).toBe(false);
    });

    test("passes on the paused state", () => {
      expect(mergeSessions(cmux, [paused], new Map(), NOW)[0]?.state).toBe("paused");
    });

    test("passes on when the limit resets", () => {
      expect(mergeSessions(cmux, [paused], new Map(), NOW)[0]?.resetsAt).toBe(RESETS);
    });
  });

  describe("with no reset time", () => {
    beforeEach(() => {
      delete paused.resetsAt;
    });

    test("is waiting when cmux says its workspace needs input", () => {
      expect(mergeSessions(cmux, [paused], new Map(), NOW)[0]?.waiting).toBe(true);
    });

    test("is not waiting when cmux doesn't say so", () => {
      expect(mergeSessions(cmux.map((s) => ({ ...s, waiting: false })), [paused], new Map(), NOW)[0]?.waiting).toBe(false);
    });
  });

  describe("once the limit has reset with nothing carrying it on", () => {
    const later = Date.parse("2026-11-30T23:00:00Z");

    test("has finished", () => {
      expect(mergeSessions(cmux, [paused], new Map(), later)[0]?.state).toBe("finished");
    });

    test("is waiting when cmux says its workspace needs input", () => {
      expect(mergeSessions(cmux, [paused], new Map(), later)[0]?.waiting).toBe(true);
    });

    test("drops the reset time", () => {
      expect(mergeSessions(cmux, [paused], new Map(), later)[0]?.resetsAt).toBeUndefined();
    });
  });
});

describe("parseCreatedRef", () => {
  test("reads the ref from cmux's OK line", () => {
    expect(parseCreatedRef("OK workspace:33\n")).toBe("workspace:33");
  });

  test("returns nothing for unexpected output", () => {
    expect(parseCreatedRef("error")).toBeUndefined();
  });
});

describe("mergeSessions with a recorded tab", () => {
  test("keeps the hook's surface id", () => {
    const hook = [{ sessionId: "s", state: "asking" as const, cwd: "/x", workspaceId: "ws-1", surfaceId: "tab-9", updatedAt: "2026-11-30T11:00:00Z" }];
    expect(mergeSessions([], hook)[0]?.surfaceId).toBe("tab-9");
  });
});

describe("cleanTitle", () => {
  test("drops an agent's status glyph", () => {
    expect(cleanTitle("✳ Fix CI")).toBe("Fix CI");
  });

  test("drops a spinner glyph", () => {
    expect(cleanTitle("◐ THE ORCHESTRATOR")).toBe("THE ORCHESTRATOR");
  });

  test("keeps a plain title", () => {
    expect(cleanTitle("SPLIT: run tests")).toBe("SPLIT: run tests");
  });

  test("keeps a title that is only symbols", () => {
    expect(cleanTitle("~/")).toBe("~/");
  });
});

describe("tabTitles", () => {
  test("maps each tab's id to its title from the tree", () => {
    const tree = { windows: [{ workspaces: [{ panes: [{ surfaces: [{ ref: "surface:7", id: "S-7", title: "✳ Review" }] }] }] }] };
    expect(tabTitles(tree).get("S-7")).toBe("✳ Review");
  });
});

describe("mergeSessions with tab titles", () => {
  const hook = [{ sessionId: "s", state: "asking" as const, cwd: "/x", workspaceId: "ws-1", surfaceId: "tab-9", updatedAt: "2026-11-30T11:00:00Z" }];
  const cmux = [{ workspaceRef: "workspace:1", workspaceId: "ws-1", title: "Group 3", cwd: "/x", waiting: false, source: "cmux" as const }];

  test("names the session after its own tab", () => {
    expect(mergeSessions(cmux, hook, new Map([["tab-9", "✳ PR Reviews"]]))[0]?.title).toBe("PR Reviews");
  });

  test("falls back to the workspace title without one", () => {
    expect(mergeSessions(cmux, hook)[0]?.title).toBe("Group 3");
  });
});

describe("agentInForeground", () => {
  const claudeRunning = ["Ss   /usr/bin/login", "S    -/bin/zsh", "S+   /Users/me/.local/bin/claude", "S+   /usr/bin/python"].join("\n");
  const claudeExited = ["Ss   /usr/bin/login", "S+   -/bin/zsh"].join("\n");

  test("accepts a tab where the agent is in the foreground", () => {
    expect(agentInForeground(claudeRunning, ["claude"])).toBe(true);
  });

  test("refuses a tab where the shell is back in the foreground", () => {
    expect(agentInForeground(claudeExited, ["claude"])).toBe(false);
  });

  test("refuses an agent that is only in the background", () => {
    expect(agentInForeground("S+   -/bin/zsh\nSN   /Users/me/.local/bin/claude", ["claude"])).toBe(false);
  });

  test("matches the process name exactly, not a substring", () => {
    expect(agentInForeground("S+   /usr/bin/claude-wrapper", ["claude"])).toBe(false);
  });
});

describe("tabTtys", () => {
  test("maps each tab to its terminal", () => {
    const tree = { windows: [{ panes: [{ surfaces: [{ ref: "surface:1", id: "SF-1", tty: "ttys001" }] }] }] };
    expect(tabTtys(tree).get("SF-1")).toBe("ttys001");
  });
});

describe("windowOf", () => {
  const tree = { windows: [{ id: "W1", workspaces: [{ id: "A", ref: "workspace:1" }] }, { id: "W2", workspaces: [{ id: "B", ref: "workspace:2" }] }] };

  test("finds the window holding a workspace by ref", () => {
    expect(windowOf(tree, "workspace:2")).toBe("W2");
  });

  test("finds the window holding a workspace by id", () => {
    expect(windowOf(tree, "A")).toBe("W1");
  });

  test("finds nothing for an unknown workspace", () => {
    expect(windowOf(tree, "workspace:9")).toBeUndefined();
  });
});

describe("activateCommand", () => {
  test("brings the cmux build that's running to the front", () => {
    expect(activateCommand({ CMUX_BUNDLE_ID: "com.cmuxterm.app.nightly" })).toEqual(["open", "-b", "com.cmuxterm.app.nightly"]);
  });

  test("falls back to the released cmux", () => {
    expect(activateCommand({})).toEqual(["open", "-b", "com.cmuxterm.app"]);
  });
});
