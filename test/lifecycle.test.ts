import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alive, forget, LOG_PATH, gone, noteRunning, notePath, predecessorGone, REPLACES_ENV, restartServer, running, sameCommand, startOf, startReplacement, stopServer } from "../src/serve/lifecycle";

const PORT = 7780;
const URL_ = "http://127.0.0.1:7780";
const PID = 4242;
const STARTED = "Tue Dec  1 12:00:00 2026";
const NOTE = { pid: PID, url: URL_, started: STARTED };
/** A process id nothing has: the largest a pid can be on macOS is 99998, and Linux's default is 4194304. */
const NO_SUCH_PID = 99_999_999;
const everyone = () => true;
const nobody = () => false;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "work-lifecycle-"));
});

describe("alive", () => {
  test("says this process is running", () => {
    expect(alive(process.pid)).toBe(true);
  });

  test("says a process that doesn't exist isn't", () => {
    expect(alive(NO_SUCH_PID)).toBe(false);
  });
});

describe("a server's note", () => {
  describe("once written", () => {
    beforeEach(() => noteRunning(PORT, NOTE, dir));

    test("is named after its port", () => {
      expect(existsSync(join(dir, "serve-7780.json"))).toBe(true);
    });

    test("can be read by its owner only", () => {
      expect(statSync(notePath(PORT, dir)).mode & 0o777).toBe(0o600);
    });

    test("says which process is serving, and where", () => {
      expect(running(PORT, dir, everyone)).toEqual(NOTE);
    });

    test("counts for nothing once its process has gone", () => {
      expect(running(PORT, dir, nobody)).toBeUndefined();
    });

    test("says nothing about another port", () => {
      expect(running(PORT + 1, dir, everyone)).toBeUndefined();
    });
  });

  describe("written by a server about itself", () => {
    beforeEach(() => noteRunning(PORT, { pid: process.pid, url: URL_ }, dir));

    test("says when its process started", () => {
      expect(running(PORT, dir)?.started).toBe(startOf(process.pid));
    });
  });

  describe("that isn't a note", () => {
    beforeEach(() => writeFileSync(notePath(PORT, dir), "not json"));

    test("counts for nothing", () => {
      expect(running(PORT, dir, everyone)).toBeUndefined();
    });
  });

  describe("forgotten by the server that wrote it", () => {
    beforeEach(() => {
      noteRunning(PORT, NOTE, dir);
      forget(PORT, PID, dir);
    });

    test("is taken away", () => {
      expect(existsSync(notePath(PORT, dir))).toBe(false);
    });
  });

  describe("forgotten by a server whose replacement has already written its own", () => {
    beforeEach(() => {
      noteRunning(PORT, { ...NOTE, pid: PID + 1 }, dir);
      forget(PORT, PID, dir);
    });

    test("stays, for the replacement", () => {
      expect(running(PORT, dir, everyone)?.pid).toBe(PID + 1);
    });
  });
});

describe("gone", () => {
  describe("for a process that stops while it waits", () => {
    test("resolves to true", async () => {
      let checks = 0;
      expect(await gone(PID, { everyMs: 1, isAlive: () => ++checks < 3 })).toBe(true);
    });
  });

  describe("for a process that never stops", () => {
    test("gives up after the time allowed", async () => {
      expect(await gone(PID, { timeoutMs: 5, everyMs: 1, isAlive: everyone })).toBe(false);
    });
  });
});

describe("sameCommand", () => {
  test("is the program that is running, with the arguments it was given", () => {
    expect(sameCommand(["bun", "/w/src/cli.ts", "serve", "--host", "tailscale-https", "--port", "7780"], "/usr/local/bin/bun"))
      .toEqual(["/usr/local/bin/bun", "/w/src/cli.ts", "serve", "--host", "tailscale-https", "--port", "7780"]);
  });
});

describe("startReplacement", () => {
  let logPath: string;
  let pid: number;
  /** A stand-in for the server: says what it was told it replaces, then stops. */
  const SAYS_WHAT_IT_REPLACES = [process.execPath, "-e", `console.log("replaces " + process.env.${REPLACES_ENV})`];

  beforeEach(async () => {
    logPath = join(dir, "logs", "serve.log");
    pid = startReplacement({ command: SAYS_WHAT_IT_REPLACES, logPath, replaces: PID });
    await gone(pid);
  });

  test("starts a process of its own", () => {
    expect(pid).not.toBe(process.pid);
  });

  test("tells it which server it replaces", () => {
    expect(readFileSync(logPath, "utf-8")).toContain(`replaces ${PID}`);
  });

  test("keeps the log, which will hold the pairing link, to its owner", () => {
    expect(statSync(logPath).mode & 0o777).toBe(0o600);
  });

  describe("with a log that anyone could read", () => {
    beforeEach(async () => {
      chmodSync(logPath, 0o644);
      await gone(startReplacement({ command: SAYS_WHAT_IT_REPLACES, logPath, replaces: PID }));
    });

    test("closes it to everyone else", () => {
      expect(statSync(logPath).mode & 0o777).toBe(0o600);
    });
  });

  describe("of a program that can't be started", () => {
    test("says so rather than naming a process that isn't there", () => {
      expect(() => startReplacement({ command: [join(dir, "no-such-program")], logPath, replaces: PID })).toThrow("couldn't start");
    });
  });

  describe("a second time", () => {
    beforeEach(async () => {
      await gone(startReplacement({ command: SAYS_WHAT_IT_REPLACES, logPath, replaces: PID + 1 }));
    });

    test("adds to the log, keeping what was there", () => {
      expect(readFileSync(logPath, "utf-8")).toBe(`replaces ${PID}\nreplaces ${PID + 1}\n`);
    });
  });
});

describe("predecessorGone", () => {
  let waitedFor: number[];
  const wait = (answer: boolean) => async (pid: number) => (waitedFor.push(pid), answer);

  beforeEach(() => {
    waitedFor = [];
  });

  describe("in a server started by hand", () => {
    test("waits for nothing", async () => {
      await predecessorGone({}, wait(true));
      expect(waitedFor).toEqual([]);
    });

    test("says it replaces nothing", async () => {
      expect(await predecessorGone({}, wait(true))).toBe(false);
    });
  });

  describe("in a replacement", () => {
    let env: Record<string, string | undefined>;
    beforeEach(() => {
      env = { [REPLACES_ENV]: String(PID) };
    });

    test("waits for the server it replaces", async () => {
      await predecessorGone(env, wait(true));
      expect(waitedFor).toEqual([PID]);
    });

    test("says it is a replacement", async () => {
      expect(await predecessorGone(env, wait(true))).toBe(true);
    });

    test("doesn't pass that on to what it starts itself", async () => {
      await predecessorGone(env, wait(true));
      expect(env).toEqual({});
    });

    test("refuses to start while that server is still running", async () => {
      await expect(predecessorGone({ [REPLACES_ENV]: String(PID) }, wait(false))).rejects.toThrow(`pid ${PID}) is still running`);
    });
  });
});

describe("stopServer", () => {
  let signalled: number[];
  const stop = (over: Parameters<typeof stopServer>[1] = {}) =>
    stopServer(PORT, { dir, isAlive: everyone, started: () => STARTED, signal: (pid) => void signalled.push(pid), wait: async () => true, ...over });

  beforeEach(() => {
    signalled = [];
  });

  describe("with a server noted on the port", () => {
    beforeEach(() => noteRunning(PORT, NOTE, dir));

    test("asks that process to stop", async () => {
      await stop();
      expect(signalled).toEqual([PID]);
    });

    test("says which process it stopped", async () => {
      expect(await stop()).toEqual({ ok: true, pid: PID });
    });

    test("takes the note away", async () => {
      await stop();
      expect(existsSync(notePath(PORT, dir))).toBe(false);
    });

    describe("whose process number now belongs to something else", () => {
      const other = { started: () => "Wed Dec  2 09:30:00 2026" };

      test("leaves that process alone", async () => {
        await stop(other);
        expect(signalled).toEqual([]);
      });

      test("says why", async () => {
        expect(await stop(other)).toEqual({ ok: false, reason: `process ${PID} isn't that work serve any more: leaving it alone` });
      });
    });

    describe("whose start time was never read", () => {
      beforeEach(() => noteRunning(PORT, { ...NOTE, started: "" }, dir));

      test("leaves the process alone", async () => {
        await stop({ started: () => "" });
        expect(signalled).toEqual([]);
      });
    });

    describe("that doesn't stop", () => {
      test("says it is still running", async () => {
        expect(await stop({ wait: async () => false })).toEqual({ ok: false, reason: `work serve (pid ${PID}) was asked to stop and is still running` });
      });
    });

    describe("that has already gone", () => {
      test("says it is no longer running", async () => {
        expect(await stop({ isAlive: nobody })).toEqual({ ok: false, reason: "the work serve noted on port 7780 is no longer running" });
      });
    });
  });

  describe("with no server noted on the port", () => {
    test("says so", async () => {
      expect(await stop()).toEqual({ ok: false, reason: "no work serve is noted on port 7780" });
    });

    test("signals nothing", async () => {
      await stop();
      expect(signalled).toEqual([]);
    });
  });
});

describe("restartServer", () => {
  let asked: { url: string; method?: string; authorization?: string }[];
  /** A server that answers a restart with this status and, when it agrees, is replaced by pid + 1. */
  const server = (status: number) => (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), method: init?.method, authorization: (init?.headers as Record<string, string>).authorization });
    if (status === 200) noteRunning(PORT, { ...NOTE, pid: PID + 1 }, dir);
    return new Response("{}", { status });
  }) as typeof fetch;
  const restart = (post: typeof fetch, over: Parameters<typeof restartServer>[2] = {}) => restartServer(PORT, "t0ken", { dir, isAlive: everyone, started: () => STARTED, post, everyMs: 1, ...over });

  beforeEach(() => {
    asked = [];
  });

  describe("with a server noted on the port", () => {
    beforeEach(() => noteRunning(PORT, NOTE, dir));

    test("asks that server to restart, with the pairing token", async () => {
      await restart(server(200));
      expect(asked).toEqual([{ url: `${URL_}/api/restart`, method: "POST", authorization: "Bearer t0ken" }]);
    });

    test("says which process replaced it", async () => {
      expect(await restart(server(200))).toEqual({ ok: true, pid: PID + 1 });
    });

    describe("whose process number now belongs to something else", () => {
      test("sends the pairing token nowhere", async () => {
        await restart(server(200), { started: () => "Wed Dec  2 09:30:00 2026" });
        expect(asked).toEqual([]);
      });
    });

    describe("that is too old to restart itself", () => {
      test("says the server wouldn't", async () => {
        expect(await restart(server(404))).toEqual({ ok: false, reason: "the server wouldn't restart (HTTP 404)" });
      });
    });

    describe("that can't be reached", () => {
      test("says so", async () => {
        const unreachable = (async () => { throw new Error("refused"); }) as unknown as typeof fetch;
        expect(await restart(unreachable)).toEqual({ ok: false, reason: `couldn't reach the server at ${URL_}` });
      });
    });

    describe("whose replacement never answers", () => {
      test("says it hasn't answered, and where its log is", async () => {
        const agreesAndVanishes = (async () => new Response("{}")) as unknown as typeof fetch;
        expect(await restart(agreesAndVanishes, { timeoutMs: 5 })).toEqual({ ok: false, reason: `the replacement hasn't answered yet: see ${LOG_PATH}` });
      });
    });
  });

  describe("with no server noted on the port", () => {
    test("says so", async () => {
      expect(await restart(server(200))).toEqual({ ok: false, reason: "no work serve is noted on port 7780" });
    });

    test("asks nothing", async () => {
      await restart(server(200));
      expect(asked).toEqual([]);
    });
  });
});
