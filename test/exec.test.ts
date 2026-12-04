import { describe, expect, test } from "bun:test";
import { openUrlCommand, run } from "../src/adapters/exec";

describe("openUrlCommand", () => {
  test("passes the link to the system opener", () => {
    expect(openUrlCommand("https://example.com").at(-1)).toBe("https://example.com");
  });

  test("refuses a link that would be read as an option", () => {
    expect(() => openUrlCommand("-a Calculator")).toThrow('can\'t start with "-"');
  });
});

describe("run with a timeout", () => {
  test("stops a command that takes too long", async () => {
    await expect(run(["sleep", "5"], { timeoutMs: 50 })).rejects.toThrow("timed out after 50ms");
  });

  test("returns the output of a command that finishes in time", async () => {
    expect(await run(["echo", "hi"], { timeoutMs: 5_000 })).toBe("hi\n");
  });
});
