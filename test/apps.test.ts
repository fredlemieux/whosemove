import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appsFor, isAppUrl, type SessionApp, withApps } from "../src/adapters/apps";
import { type ConductorWorkspace, matchWorkspace, readWorkspaces } from "../src/adapters/conductor";
import type { Session } from "../src/types";

const ID = "00000000-1111-2222-3333-444444444444";
const ws = (over: Partial<ConductorWorkspace> = {}): ConductorWorkspace => ({ id: ID, path: "/c/workspaces/app/oslo", name: "Fix the login page", state: "ready", ...over });

describe("matchWorkspace", () => {
  describe("an agent in a workspace's folder", () => {
    test("links to that workspace", () => {
      expect(matchWorkspace([ws()], "/c/workspaces/app/oslo")?.url).toBe(`conductor://workspace?id=${ID}`);
    });

    test("is titled with the workspace's name", () => {
      expect(matchWorkspace([ws()], "/c/workspaces/app/oslo")?.title).toBe("Fix the login page");
    });

    test("isn't marked archived while the workspace is live", () => {
      expect(matchWorkspace([ws()], "/c/workspaces/app/oslo")?.archived).toBeUndefined();
    });
  });

  describe("an agent in a subfolder of a workspace", () => {
    test("links to that workspace", () => {
      expect(matchWorkspace([ws()], "/c/workspaces/app/oslo/packages/web")?.url).toBe(`conductor://workspace?id=${ID}`);
    });
  });

  describe("an agent in a folder that only starts with a workspace's name", () => {
    test("matches nothing", () => {
      expect(matchWorkspace([ws()], "/c/workspaces/app/oslo-2")).toBeUndefined();
    });
  });

  describe("an archived workspace", () => {
    test("is marked archived", () => {
      expect(matchWorkspace([ws({ state: "archived" })], "/c/workspaces/app/oslo")?.archived).toBe(true);
    });
  });

  describe("a workspace whose id isn't a UUID", () => {
    test("gets no link", () => {
      expect(matchWorkspace([ws({ id: "x&open=evil" })], "/c/workspaces/app/oslo")).toBeUndefined();
    });
  });
});

describe("readWorkspaces", () => {
  let dbPath: string;

  beforeEach(() => {
    dbPath = join(mkdtempSync(join(tmpdir(), "conductor-")), "conductor.db");
    const db = new Database(dbPath);
    db.run("CREATE TABLE workspaces (local_id TEXT, id TEXT, workspace_path TEXT, workspace_name TEXT, state TEXT)");
    db.run("INSERT INTO workspaces VALUES ('l1', ?, '/c/oslo', 'Fix the login page', 'archived')", [ID]);
    db.run("INSERT INTO workspaces VALUES ('l2', NULL, '/c/lima', 'Not synced', 'ready')");
    db.close();
  });

  test("reads each workspace's id, folder, name and state", () => {
    expect(readWorkspaces(dbPath)).toEqual([{ id: ID, path: "/c/oslo", name: "Fix the login page", state: "archived" }]);
  });

  test("returns nothing when Conductor isn't installed", () => {
    expect(readWorkspaces("/nowhere/conductor.db")).toEqual([]);
  });

  describe("when this version of Conductor records PR titles", () => {
    beforeEach(() => {
      const db = new Database(dbPath);
      db.run("ALTER TABLE workspaces ADD COLUMN pr_title TEXT");
      db.run("INSERT INTO workspaces VALUES ('l3', ?, '/c/rome', '', 'ready', 'Add audit log')", [ID.replace(/0/g, "9")]);
      db.close();
    });

    test("names a workspace you never named by its PR's title", () => {
      expect(readWorkspaces(dbPath).find((w) => w.path === "/c/rome")?.name).toBe("Add audit log");
    });

    test("keeps the name you gave a workspace", () => {
      expect(readWorkspaces(dbPath).find((w) => w.path === "/c/oslo")?.name).toBe("Fix the login page");
    });
  });
});

describe("withApps", () => {
  const app: SessionApp = { find: (cwd) => (cwd === "/c/oslo" ? { name: "Conductor", url: `conductor://workspace?id=${ID}`, title: "Fix the login page" } : undefined) };
  const s = (over: Partial<Session>): Session => ({ workspaceRef: "", title: "oslo", cwd: "/c/oslo", waiting: false, source: "hook", ...over });

  describe("an agent with no terminal tab, in an app's folder", () => {
    test("gets the app's link", () => {
      expect(withApps([s({})], [app])[0]!.app).toEqual({ name: "Conductor", url: `conductor://workspace?id=${ID}` });
    });

    test("takes the app's title", () => {
      expect(withApps([s({})], [app])[0]!.title).toBe("Fix the login page");
    });
  });

  describe("several agents in one app workspace", () => {
    const older = s({ hookSessionId: "H-1", updatedAt: "2026-12-01T10:00:00Z" });
    const newer = s({ hookSessionId: "H-2", updatedAt: "2026-12-02T10:00:00Z" });

    test("keep only the most recent", () => {
      expect(withApps([older, newer], [app]).map((x) => x.hookSessionId)).toEqual(["H-2"]);
    });

    test("keep the one waiting on you, however old", () => {
      expect(withApps([s({ hookSessionId: "H-1", waiting: true, updatedAt: "2026-12-01T10:00:00Z" }), newer], [app]).map((x) => x.hookSessionId)).toEqual(["H-1"]);
    });
  });

  describe("an agent in a terminal tab", () => {
    test("is left alone, even in an app's folder", () => {
      expect(withApps([s({ workspaceRef: "workspace:1", surfaceId: "SF-1" })], [app])[0]!.app).toBeUndefined();
    });
  });

  describe("an agent in no app's folder", () => {
    test("is left alone", () => {
      expect(withApps([s({ cwd: "/elsewhere" })], [app])[0]!.app).toBeUndefined();
    });
  });
});

describe("appsFor", () => {
  test("uses every app when none are configured", () => {
    expect(appsFor({ adapter: "cmux" })).toHaveLength(1);
  });

  test("uses none when configured with an empty list", () => {
    expect(appsFor({ adapter: "cmux", apps: [] })).toEqual([]);
  });

  test("rejects an unknown app", () => {
    expect(() => appsFor({ adapter: "cmux", apps: ["nope"] })).toThrow('Unknown session app "nope"');
  });
});

describe("isAppUrl", () => {
  test("accepts a Conductor workspace link", () => {
    expect(isAppUrl(`conductor://workspace?id=${ID}`)).toBe(true);
  });

  test("refuses any other link", () => {
    expect(isAppUrl("https://example.com")).toBe(false);
  });

  test("refuses a Conductor link with anything after the id", () => {
    expect(isAppUrl(`conductor://workspace?id=${ID}&x=1`)).toBe(false);
  });
});
