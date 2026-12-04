import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/adapters/exec";
import {
  CHECK_EVERY_MS, type CloneFacts, checkForUpdate, noticeLine, readUpdateState, runUpdate, serveUpdate, serveUpdateLine, shouldCheck, updateBlocker,
} from "../src/update";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const state = (hoursAgo: number, behind = 0) => ({ checkedAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(), behind });

describe("shouldCheck", () => {
  test("checks when it never has", () => {
    expect(shouldCheck(null, NOW, false)).toBe(true);
  });

  test("waits when it checked within a day", () => {
    expect(shouldCheck(state(23), NOW, false)).toBe(false);
  });

  test("checks again after a day", () => {
    expect(shouldCheck(state(CHECK_EVERY_MS / 3_600_000), NOW, false)).toBe(true);
  });

  test("never checks when disabled", () => {
    expect(shouldCheck(null, NOW, true)).toBe(false);
  });
});

describe("serveUpdate", () => {
  describe("when the install changed after the server started", () => {
    test("asks for a restart", () => {
      expect(serveUpdate(state(1, 0), "aaa", "bbb", false)).toEqual({ kind: "restart" });
    });

    test("asks for a restart even with update checks off", () => {
      expect(serveUpdate(null, "aaa", "bbb", true)).toEqual({ kind: "restart" });
    });

    test("asks for a restart rather than an update when both apply", () => {
      expect(serveUpdate(state(1, 3), "aaa", "bbb", false)).toEqual({ kind: "restart" });
    });
  });

  describe("when the server runs the installed version", () => {
    test("offers an update when the remote is ahead", () => {
      expect(serveUpdate(state(1, 3), "aaa", "aaa", false)).toEqual({ kind: "update", behind: 3 });
    });

    test("is silent when up to date", () => {
      expect(serveUpdate(state(1, 0), "aaa", "aaa", false)).toBeNull();
    });

    test("is silent when the last check failed", () => {
      expect(serveUpdate({ ...state(1, 3), error: "offline" }, "aaa", "aaa", false)).toBeNull();
    });

    test("is silent with update checks off", () => {
      expect(serveUpdate(state(1, 3), "aaa", "aaa", true)).toBeNull();
    });
  });

  describe("when the commit can't be read", () => {
    test("doesn't ask for a restart", () => {
      expect(serveUpdate(state(1, 0), "aaa", "", false)).toBeNull();
    });
  });
});

describe("serveUpdateLine", () => {
  test("tells you to update, then restart", () => {
    expect(serveUpdateLine({ kind: "update", behind: 2 })).toBe("⬆ update available (2 new commits): work update, then restart work serve");
  });

  test("tells you to restart once updated", () => {
    expect(serveUpdateLine({ kind: "restart" })).toBe("⬆ work was updated: restart work serve to use the new version");
  });
});

describe("noticeLine", () => {
  test("is silent when up to date", () => {
    expect(noticeLine(state(1, 0), false)).toBeNull();
  });

  test("counts the new commits", () => {
    expect(noticeLine(state(1, 3), false)).toBe("⬆ update available (3 new commits): work update");
  });

  test("uses the singular for one commit", () => {
    expect(noticeLine(state(1, 1), false)).toContain("1 new commit)");
  });

  test("is silent after a failed check", () => {
    expect(noticeLine({ ...state(1, 3), error: "offline" }, false)).toBeNull();
  });

  test("is silent when disabled", () => {
    expect(noticeLine(state(1, 3), true)).toBeNull();
  });
});

describe("updateBlocker", () => {
  const ok: CloneFacts = { isRepo: true, branch: "main", defaultBranch: "main", dirty: [], ahead: 0 };

  test("allows a clean clone on the default branch", () => {
    expect(updateBlocker(ok)).toBeNull();
  });

  test("refuses an install that isn't a git clone", () => {
    expect(updateBlocker({ ...ok, isRepo: false })).toContain("not a git clone");
  });

  test("refuses another branch, naming it", () => {
    expect(updateBlocker({ ...ok, branch: "my-feature" })).toContain(`"my-feature"`);
  });

  test("refuses uncommitted changes, listing the files", () => {
    expect(updateBlocker({ ...ok, dirty: ["src/cli.ts"] })).toContain("src/cli.ts");
  });

  test("refuses local commits the remote doesn't have", () => {
    expect(updateBlocker({ ...ok, ahead: 2 })).toContain("2 local commits");
  });
});

// ---- against real git: a bare origin, a "maintainer" clone that publishes, and an install clone ----

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
});

let root: string;
let maintainer: string;
const git = (dir: string, ...args: string[]) => run(["git", "-C", dir, ...args]);

async function publish(file: string, content = "x") {
  writeFileSync(join(maintainer, file), content);
  await git(maintainer, "add", "-A");
  await git(maintainer, "commit", "-q", "-m", `change ${file}`);
  await git(maintainer, "push", "-q", "origin", "main");
}

async function freshInstall(): Promise<string> {
  const dir = mkdtempSync(join(root, "install-"));
  await run(["git", "clone", "-q", join(root, "origin.git"), dir]);
  return dir;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "work-update-"));
  await run(["git", "init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  maintainer = join(root, "maintainer");
  await run(["git", "init", "-q", "-b", "main", maintainer]);
  await git(maintainer, "remote", "add", "origin", join(root, "origin.git"));
  await publish("README.md", "v1");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("runUpdate", () => {
  let install: string;
  let statePath: string;
  let installs: string[];
  const update = () => runUpdate(install, { statePath, install: async (d) => void installs.push(d) });

  beforeEach(async () => {
    install = await freshInstall();
    statePath = join(root, `state-${Math.random()}.json`);
    installs = [];
  });

  describe("when nothing new is published", () => {
    test("reports up to date", async () => {
      expect((await update()).updated).toBe(false);
    });
  });

  describe("when a new commit is published", () => {
    beforeEach(() => publish(`f-${Math.random()}.txt`));

    test("fast-forwards to it", async () => {
      await update();
      expect((await git(install, "rev-parse", "HEAD")).trim()).toBe((await git(maintainer, "rev-parse", "HEAD")).trim());
    });

    test("lists the new commits", async () => {
      expect((await update()).commits).toHaveLength(1);
    });

    test("skips the dependency install when package files didn't change", async () => {
      await update();
      expect(installs).toEqual([]);
    });

    test("records that it is now up to date", async () => {
      await update();
      expect(readUpdateState(statePath)?.behind).toBe(0);
    });
  });

  describe("when package.json changes", () => {
    test("reinstalls dependencies", async () => {
      await publish("package.json", `{"v":${Math.random()}}`);
      await update();
      expect(installs).toEqual([install]);
    });
  });

  describe("when the install has uncommitted changes", () => {
    test("refuses and leaves them alone", async () => {
      writeFileSync(join(install, "README.md"), "my edit");
      await expect(update()).rejects.toThrow("uncommitted changes");
    });
  });

  describe("when the install is on another branch", () => {
    test("refuses", async () => {
      await git(install, "checkout", "-q", "-b", "mine");
      await expect(update()).rejects.toThrow(`"mine"`);
    });
  });
});

describe("checkForUpdate", () => {
  test("counts commits the install is behind", async () => {
    const install = await freshInstall();
    await publish(`g-${Math.random()}.txt`);
    await publish(`h-${Math.random()}.txt`);
    expect((await checkForUpdate(install, join(root, `s-${Math.random()}.json`), NOW)).behind).toBe(2);
  });

  test("records an error instead of throwing when the remote is unreachable", async () => {
    const install = await freshInstall();
    await git(install, "remote", "set-url", "origin", join(root, "missing.git"));
    expect((await checkForUpdate(install, join(root, `s-${Math.random()}.json`), NOW)).error).toBeDefined();
  });
});
