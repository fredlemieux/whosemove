import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapterEnv, envVar, parseDotenv } from "../src/adapters/env";

describe("parseDotenv", () => {
  test("reads KEY=value lines", () => {
    expect(parseDotenv("A=1\nB=2")).toEqual({ A: "1", B: "2" });
  });

  test("skips comments and blank lines", () => {
    expect(parseDotenv("# note\n\nA=1")).toEqual({ A: "1" });
  });

  test("accepts an export prefix", () => {
    expect(parseDotenv("export A=1")).toEqual({ A: "1" });
  });

  test("strips matching quotes", () => {
    expect(parseDotenv(`A="hello world"`)).toEqual({ A: "hello world" });
  });

  test("keeps a # inside quotes", () => {
    expect(parseDotenv(`A="a#b"`)).toEqual({ A: "a#b" });
  });

  test("drops a trailing comment on an unquoted value", () => {
    expect(parseDotenv("A=1 # why")).toEqual({ A: "1" });
  });
});

describe("adapterEnv", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-env-"));
    writeFileSync(join(dir, "one.env"), "TOKEN=from-one\nONLY_ONE=yes");
    writeFileSync(join(dir, "two.env"), "TOKEN=from-two");
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe("with one envFile", () => {
    test("exposes the file's variables", () => {
      expect(adapterEnv({ adapter: "x", envFile: join(dir, "one.env") }, {}).TOKEN).toBe("from-one");
    });
  });

  describe("with several envFiles", () => {
    test("lets a later file override an earlier one", () => {
      const env = adapterEnv({ adapter: "x", envFile: [join(dir, "one.env"), join(dir, "two.env")] }, {});
      expect(env.TOKEN).toBe("from-two");
    });
  });

  describe("when the shell already sets the variable", () => {
    test("keeps the shell's value", () => {
      expect(adapterEnv({ adapter: "x", envFile: join(dir, "one.env") }, { TOKEN: "shell" }).TOKEN).toBe("shell");
    });
  });

  describe("when the envFile is missing", () => {
    test("throws naming the file", () => {
      expect(() => adapterEnv({ adapter: "x", envFile: join(dir, "nope.env") }, {})).toThrow("nope.env");
    });
  });
});

describe("envVar", () => {
  describe("without an env mapping", () => {
    test("reads the default variable name", () => {
      expect(envVar({ adapter: "jira" }, { JIRA_EMAIL: "a@b" }, "email", "JIRA_EMAIL")).toBe("a@b");
    });
  });

  describe("with an env mapping", () => {
    test("reads the mapped variable name", () => {
      expect(envVar({ adapter: "jira", env: { email: "WORK_EMAIL" } }, { WORK_EMAIL: "c@d" }, "email", "JIRA_EMAIL")).toBe("c@d");
    });
  });

  describe("when the variable is unset", () => {
    test("throws naming the variable it looked for", () => {
      expect(() => envVar({ adapter: "jira", env: { token: "MY_TOKEN" } }, {}, "token", "JIRA_API_TOKEN")).toThrow("MY_TOKEN");
    });
  });
});
