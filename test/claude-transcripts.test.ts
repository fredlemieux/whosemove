// The claude-transcripts history adapter, on made-up transcripts in a folder of their own.
import { beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeTranscriptsAdapter, INDEX_VERSION, readIndex } from "../src/adapters/claude-transcripts";
import type { PastSession } from "../src/adapters/types";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const DAY = 86_400_000;
const PROJECT = "-w-app";

const line = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`;
const start = (id: string, at = "2026-11-30T09:00:00.000Z") => line({ type: "queue-operation", operation: "enqueue", timestamp: at, sessionId: id });
const user = (id: string, branch: string, text = "Build the payment form") =>
  line({ type: "user", cwd: "/w/app", gitBranch: branch, timestamp: "2026-11-30T09:01:00.000Z", sessionId: id, message: { role: "user", content: text } });
const prLink = (id: string, number: number, repo = "acme/app") =>
  line({ type: "pr-link", sessionId: id, prNumber: number, prUrl: `https://code.test/${repo}/pull/${number}`, prRepository: repo, timestamp: "2026-11-30T10:00:00.000Z" });

describe("claude-transcripts", () => {
  let dir: string;
  let projects: string;
  let index: string;
  const write = (id: string, text: string, project = PROJECT) => {
    mkdirSync(join(projects, project), { recursive: true });
    writeFileSync(join(projects, project, `${id}.jsonl`), text);
  };
  const append = (id: string, text: string) => appendFileSync(join(projects, PROJECT, `${id}.jsonl`), text);
  const age = (id: string, days: number) => {
    const at = new Date(NOW - days * DAY);
    utimesSync(join(projects, PROJECT, `${id}.jsonl`), at, at);
  };
  const read = (over: Record<string, unknown> = {}) =>
    claudeTranscriptsAdapter({ adapter: "claude-transcripts", dirs: [projects], index, ...over }).collect({ now: NOW, env: {} });
  const only = async (over: Record<string, unknown> = {}): Promise<PastSession> => (await read(over))[0]!;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-transcripts-"));
    projects = join(dir, "projects");
    index = join(dir, "cache", "history.json");
    mkdirSync(projects);
  });

  describe("a session that ran on one branch and opened a PR", () => {
    beforeEach(() => write("sess-1", start("sess-1") + user("sess-1", "CHK-2-payment-form") + prLink("sess-1", 12)));

    test("is found by its transcript's name", async () => {
      expect((await only()).sessionId).toBe("sess-1");
    });

    test("is in the folder its transcript is in", async () => {
      expect((await only()).project).toBe(PROJECT);
    });

    test("says which adapter found it", async () => {
      expect((await only()).source).toBe("claude-transcripts");
    });

    test("has the branch it ran on", async () => {
      expect((await only()).branches).toEqual(["CHK-2-payment-form"]);
    });

    test("has the PR it linked, with the branch it was on then", async () => {
      expect((await only()).prs).toEqual([{ repo: "acme/app", number: 12, branch: "CHK-2-payment-form" }]);
    });

    test("started at its first line's time", async () => {
      expect((await only()).startedAt).toBe("2026-11-30T09:00:00.000Z");
    });

    test("ended when its transcript was last written", async () => {
      age("sess-1", 2);
      expect((await only()).endedAt).toBe(new Date(NOW - 2 * DAY).toISOString());
    });
  });

  describe("a session that moved between branches", () => {
    beforeEach(() => write("sess-1", start("sess-1") + user("sess-1", "CHK-2-form") + user("sess-1", "HEAD") + prLink("sess-1", 12) + user("sess-1", "CHK-3-receipt") + prLink("sess-1", 13) + user("sess-1", "CHK-2-form")));

    test("has each branch once, first seen first", async () => {
      expect((await only()).branches).toEqual(["CHK-2-form", "HEAD", "CHK-3-receipt"]);
    });

    test("credits each PR to the branch it was on when it linked it", async () => {
      expect((await only()).prs.map((p) => p.branch)).toEqual(["HEAD", "CHK-3-receipt"]);
    });
  });

  describe("a session that linked the same PR twice", () => {
    beforeEach(() => write("sess-1", start("sess-1") + user("sess-1", "CHK-2-form") + prLink("sess-1", 12) + prLink("sess-1", 12)));

    test("has it once", async () => {
      expect((await only()).prs).toHaveLength(1);
    });
  });

  describe("a session that only talked about a branch and a PR", () => {
    beforeEach(() => write("sess-1", start("sess-1") + user("sess-1", "CHK-2-form", 'see {"gitBranch":"CHK-9-other"} and {"type":"pr-link","prNumber":99}')));

    test("has no branch from the text", async () => {
      expect((await only()).branches).toEqual(["CHK-2-form"]);
    });

    test("has no PR from the text", async () => {
      expect((await only()).prs).toEqual([]);
    });
  });

  describe("a session with neither a branch nor a PR", () => {
    beforeEach(() => write("sess-1", start("sess-1")));

    test("isn't given, since nothing could match it", async () => {
      expect(await read()).toEqual([]);
    });
  });

  describe("a subagent's transcript, in its session's folder", () => {
    beforeEach(() => {
      write("sess-1", start("sess-1") + user("sess-1", "CHK-2-form"));
      write("agent-a1", start("sess-1") + user("sess-1", "CHK-2-form") + prLink("sess-1", 12), join(PROJECT, "sess-1", "subagents"));
    });

    test("isn't a session of its own", async () => {
      expect((await read()).map((s) => s.sessionId)).toEqual(["sess-1"]);
    });
  });

  describe("a transcript older than maxAgeDays", () => {
    beforeEach(() => {
      write("sess-1", start("sess-1") + user("sess-1", "CHK-2-form"));
      age("sess-1", 10);
    });

    test("is left out", async () => {
      expect(await read({ maxAgeDays: 7 })).toEqual([]);
    });

    test("is kept by default, up to 60 days", async () => {
      expect(await read()).toHaveLength(1);
    });
  });

  describe("the projects folder from CLAUDE_CONFIG_DIR, with no dirs given", () => {
    beforeEach(() => write("sess-1", start("sess-1") + user("sess-1", "CHK-2-form")));

    test("is the one read", async () => {
      const found = await claudeTranscriptsAdapter({ adapter: "claude-transcripts", index }).collect({ now: NOW, env: { CLAUDE_CONFIG_DIR: dir } });
      expect(found.map((s) => s.sessionId)).toEqual(["sess-1"]);
    });
  });

  describe("options it can't use", () => {
    test("refuses a maxAgeDays that isn't above 0", async () => {
      await expect(read({ maxAgeDays: 0 })).rejects.toThrow("maxAgeDays");
    });

    test("refuses dirs that aren't a list", async () => {
      await expect(read({ dirs: "~/x" })).rejects.toThrow("dirs");
    });
  });
});

describe("claude-transcripts' index", () => {
  let dir: string;
  let projects: string;
  let index: string;
  const path = (id: string) => join(projects, PROJECT, `${id}.jsonl`);
  const read = () => claudeTranscriptsAdapter({ adapter: "claude-transcripts", dirs: [projects], index }).collect({ now: NOW, env: {} });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "work-transcripts-"));
    projects = join(dir, "projects");
    index = join(dir, "cache", "history.json");
    mkdirSync(join(projects, PROJECT), { recursive: true });
    writeFileSync(path("sess-1"), start("sess-1") + user("sess-1", "CHK-2-form") + prLink("sess-1", 12));
    await read();
  });

  describe("once read", () => {
    test("is written", () => {
      expect(readIndex(index).files[path("sess-1")]?.sessionId).toBe("sess-1");
    });

    test("has its version", () => {
      expect(readIndex(index).version).toBe(INDEX_VERSION);
    });

    test("keeps nothing anyone wrote in the session", () => {
      expect(readFileSync(index, "utf8")).not.toContain("payment form");
    });

    test("leaves no temporary file beside it", () => {
      expect(readdirSync(join(dir, "cache"))).toEqual(["history.json"]);
    });

    test("is read up to the end of the last line", () => {
      expect(readIndex(index).files[path("sess-1")]?.offset).toBe(readFileSync(path("sess-1")).length);
    });
  });

  describe("when the transcript grows", () => {
    beforeEach(() => appendFileSync(path("sess-1"), user("sess-1", "CHK-3-receipt") + prLink("sess-1", 13)));

    test("finds what was appended", async () => {
      expect((await read())[0]!.prs.map((p) => p.number)).toEqual([12, 13]);
    });

    test("reads on from where it stopped, not from the start", async () => {
      // What was read before is only in the index: a session found again from the start would lose it.
      const kept = readIndex(index);
      kept.files[path("sess-1")]!.branches = ["only-in-the-index"];
      writeFileSync(index, JSON.stringify(kept));
      expect((await read())[0]!.branches).toEqual(["only-in-the-index", "CHK-3-receipt"]);
    });
  });

  describe("when the transcript ends in a line not finished yet", () => {
    beforeEach(() => appendFileSync(path("sess-1"), prLink("sess-1", 13).slice(0, 30)));

    test("leaves that line for the next read", async () => {
      expect((await read())[0]!.prs.map((p) => p.number)).toEqual([12]);
    });

    describe("and then the line is finished", () => {
      beforeEach(async () => {
        await read();
        appendFileSync(path("sess-1"), prLink("sess-1", 13).slice(30));
      });

      test("reads the whole line", async () => {
        expect((await read())[0]!.prs.map((p) => p.number)).toEqual([12, 13]);
      });
    });
  });

  describe("when the transcript is rewritten shorter", () => {
    beforeEach(() => writeFileSync(path("sess-1"), start("sess-1") + user("sess-1", "CHK-5-new")));

    test("reads it again from the start", async () => {
      expect((await read())[0]!.branches).toEqual(["CHK-5-new"]);
    });
  });

  describe("when the transcript is gone", () => {
    beforeEach(async () => {
      rmSync(path("sess-1"));
      await read();
    });

    test("drops its entry", () => {
      expect(readIndex(index).files).toEqual({});
    });
  });

  describe("when the transcript grows older than maxAgeDays", () => {
    beforeEach(async () => {
      const at = new Date(NOW - 90 * DAY);
      utimesSync(path("sess-1"), at, at);
      await read();
    });

    test("drops its entry", () => {
      expect(readIndex(index).files).toEqual({});
    });
  });

  describe("when it's deleted", () => {
    beforeEach(() => rmSync(index));

    test("is rebuilt with the same sessions", async () => {
      expect((await read()).map((s) => [s.sessionId, s.prs.length])).toEqual([["sess-1", 1]]);
    });
  });

  describe("when it's corrupt", () => {
    beforeEach(() => writeFileSync(index, "{ not json"));

    test("is rebuilt with the same sessions", async () => {
      expect((await read()).map((s) => s.sessionId)).toEqual(["sess-1"]);
    });
  });

  describe("when it's of another version", () => {
    beforeEach(() => writeFileSync(index, JSON.stringify({ version: INDEX_VERSION + 1, files: { [path("sess-1")]: { sessionId: "stale" } } })));

    test("is rebuilt rather than read", async () => {
      expect((await read()).map((s) => s.sessionId)).toEqual(["sess-1"]);
    });
  });

  describe("when nothing changed since it was written", () => {
    beforeEach(() => writeFileSync(index, readFileSync(index, "utf8").replace('"sess-1"', '"sess-kept"')));

    test("is used as it is", async () => {
      expect((await read()).map((s) => s.sessionId)).toEqual(["sess-kept"]);
    });

    test("isn't written again", async () => {
      await read();
      expect(readFileSync(index, "utf8")).toContain("sess-kept");
    });
  });
});
