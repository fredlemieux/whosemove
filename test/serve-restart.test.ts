// A real `work serve`, started as its own process on a port of its own, then restarted and stopped the way the
// dashboard's button and `work serve stop` do it. No source is read: the config names none that needs the network.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alive, gone, type Running } from "../src/serve/lifecycle";

const CLI = join(import.meta.dir, "../src/cli.ts");
const HOST = "127.0.0.1";
/** Starting a server, and a second in its place, takes a few seconds on a busy machine. */
const TIMEOUT = 90_000;
const OFFLINE_CONFIG = { worktrees: { adapter: "git", repos: {} }, codeHost: { adapter: "offline" }, tickets: { adapter: "none" }, sessions: { adapter: "none" }, updateCheck: false };

let dir: string;
let port: number;
let env: Record<string, string>;
let first: Running;
let token: string;

/** A port nothing is listening on, found by asking for any and letting it go. */
function freePort(): number {
  const probe = Bun.serve({ port: 0, hostname: HOST, fetch: () => new Response() });
  const free = probe.port!;
  probe.stop(true);
  return free;
}

const note = (): Running | undefined => {
  try {
    return JSON.parse(readFileSync(join(dir, `serve-${port}.json`), "utf-8"));
  } catch {
    return undefined;
  }
};
const work = (...args: string[]) => Bun.spawn([process.execPath, CLI, ...args], { env, stdout: "pipe", stderr: "pipe" });
const post = (path: string) => fetch(`http://${HOST}:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
const answers = async () => (await fetch(`http://${HOST}:${port}/api/state`, { headers: { authorization: `Bearer ${token}` } }).catch(() => undefined))?.status === 200;

async function until(what: string, reached: () => boolean | Promise<boolean>) {
  for (let waited = 0; waited < TIMEOUT / 2; waited += 100) {
    if (await reached()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting until ${what}`);
}

/** The server that took over from `first`, once it answers. */
async function replacement(): Promise<Running> {
  await until("a replacement is serving", async () => note() !== undefined && note()!.pid !== first.pid && (await answers()));
  return note()!;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "work-serve-restart-"));
  port = freePort();
  writeFileSync(join(dir, "config.json"), JSON.stringify(OFFLINE_CONFIG));
  env = {
    ...(process.env as Record<string, string>),
    WORK_CONFIG: join(dir, "config.json"), WORK_SERVE_TOKEN_FILE: join(dir, "token"), WORK_SERVE_DIR: dir, WORK_CACHE: join(dir, "status.json"),
    WORK_SESSIONS_DIR: join(dir, "sessions"), WORK_UPDATE_STATE: join(dir, "update.json"), WORK_LEDGER: join(dir, "launched.json"), WORK_NO_UPDATE_CHECK: "1",
  };
  work("serve", "--host", HOST, "--port", String(port));
  await until("the server is serving", () => note() !== undefined);
  first = note()!;
  token = readFileSync(join(dir, "token"), "utf-8").trim();
}, TIMEOUT);

afterEach(async () => {
  for (const pid of new Set([first.pid, note()?.pid])) {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
  }
});

describe("a running work serve", () => {
  describe("asked to restart", () => {
    let second: Running;

    beforeEach(async () => {
      await post("/api/restart");
      second = await replacement();
    }, TIMEOUT);

    test("is replaced by a new process", () => {
      expect(second.pid).not.toBe(first.pid);
    });

    test("stops the process that was serving", async () => {
      expect(await gone(first.pid)).toBe(true);
    });

    test("answers on the same address", () => {
      expect(second.url).toBe(`http://${HOST}:${port}`);
    });

    test("still takes the same pairing token", async () => {
      expect(await answers()).toBe(true);
    });

    test("writes what it would have printed to its log", () => {
      expect(readFileSync(join(dir, "serve.log"), "utf-8")).toContain(`work serve: listening on http://${HOST}:${port}`);
    });

    describe("then stopped with work serve stop", () => {
      let said: string;

      beforeEach(async () => {
        const stop = work("serve", "stop", "--port", String(port));
        said = await new Response(stop.stdout).text();
        await stop.exited;
      }, TIMEOUT);

      test("stops the replacement, which has no terminal", () => {
        expect(alive(second.pid)).toBe(false);
      });

      test("says which process it stopped", () => {
        expect(said.trim()).toBe(`Stopped work serve (pid ${second.pid}).`);
      });

      test("leaves no note behind", () => {
        expect(note()).toBeUndefined();
      });
    });
  });

  describe("restarted with work serve restart", () => {
    let said: string;

    beforeEach(async () => {
      const restart = work("serve", "restart", "--port", String(port));
      said = await new Response(restart.stdout).text();
      await restart.exited;
    }, TIMEOUT);

    test("says which process replaced it", () => {
      expect(said.trim()).toBe(`Restarted work serve (pid ${note()!.pid}).`);
    });

    test("is replaced by a new process", () => {
      expect(note()!.pid).not.toBe(first.pid);
    });
  });

  describe("sent the signal a closing terminal sends", () => {
    beforeEach(async () => {
      process.kill(first.pid, "SIGHUP");
      await gone(first.pid);
    }, TIMEOUT);

    test("takes its note away as it goes", () => {
      expect(note()).toBeUndefined();
    });
  });
});
