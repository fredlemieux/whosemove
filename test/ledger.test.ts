import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Launch, linkSessions, liveLaunch, readLedger, recordLaunch } from "../src/launch/ledger";
import type { Session } from "../src/types";

const entry = (over: Partial<Launch> = {}): Launch => ({
  itemKey: "ABC-1", kind: "review", ref: "workspace:3", id: "UUID-3", workDir: "/w", launchDir: "/w", launchedAt: "2026-12-01T10:00:00Z", ...over,
});
const session = (over: Partial<Session> = {}): Session => ({ workspaceRef: "workspace:3", workspaceId: "UUID-3", title: "t", cwd: "/home", waiting: false, source: "cmux", ...over });

describe("ledger file", () => {
  let path: string;

  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), "work-ledger-")), "launched.json");
  });

  afterEach(() => rmSync(path, { force: true }));

  test("reads as empty when missing", () => {
    expect(readLedger(path)).toEqual([]);
  });

  test("keeps a recorded launch", () => {
    recordLaunch(entry(), path, Date.parse("2026-12-01T11:00:00Z"));
    expect(readLedger(path)).toHaveLength(1);
  });

  test("drops launches older than two weeks when recording", () => {
    recordLaunch(entry({ launchedAt: "2026-11-01T00:00:00Z" }), path, Date.parse("2026-11-01T01:00:00Z"));
    recordLaunch(entry(), path, Date.parse("2026-12-01T11:00:00Z"));
    expect(readLedger(path).map((l) => l.launchedAt)).toEqual(["2026-12-01T10:00:00Z"]);
  });
});

describe("linkSessions", () => {
  test("tags a launched cmux session with its item", () => {
    expect(linkSessions([session()], [entry()])[0]?.itemKey).toBe("ABC-1");
  });

  test("matches a hook session by workspace id", () => {
    const hook = session({ workspaceRef: "UUID-3", source: "hook" });
    expect(linkSessions([hook], [entry({ ref: undefined })])[0]?.itemKey).toBe("ABC-1");
  });

  test("leaves sessions work did not launch alone", () => {
    expect(linkSessions([session({ workspaceRef: "workspace:9", workspaceId: "UUID-9" })], [entry()])[0]?.itemKey).toBeUndefined();
  });
});

describe("liveLaunch", () => {
  test("finds a launch whose session is still running", () => {
    expect(liveLaunch([entry()], [session()], "ABC-1", "review")?.session.workspaceRef).toBe("workspace:3");
  });

  test("ignores a launch for another kind of need", () => {
    expect(liveLaunch([entry({ kind: "changes" })], [session()], "ABC-1", "review")).toBeUndefined();
  });

  test("ignores a launch whose session has gone", () => {
    expect(liveLaunch([entry()], [], "ABC-1", "review")).toBeUndefined();
  });
});
