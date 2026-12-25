import { describe, expect, test } from "bun:test";
import { launch, openUrlCommand, run } from "../src/adapters/exec";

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

describe("launch", () => {
  test("returns once the shell exits, though a child it started keeps running", async () => {
    const started = Date.now();
    await launch("sleep 5 &", 2_000);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("stops a command that takes too long", async () => {
    await expect(launch("sleep 5", 50)).rejects.toThrow("timed out after 50ms");
  });

  test("reports a command that fails", async () => {
    await expect(launch("exit 3", 2_000)).rejects.toThrow("failed (3)");
  });
});
