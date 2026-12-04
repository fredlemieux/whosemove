import { describe, expect, test } from "bun:test";
import { openUrlCommand } from "../src/adapters/exec";

describe("openUrlCommand", () => {
  test("passes the link to the system opener", () => {
    expect(openUrlCommand("https://example.com").at(-1)).toBe("https://example.com");
  });

  test("refuses a link that would be read as an option", () => {
    expect(() => openUrlCommand("-a Calculator")).toThrow('can\'t start with "-"');
  });
});
