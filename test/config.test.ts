import { describe, expect, test } from "bun:test";
import { buildAdapter } from "../src/adapters/registry";
import { parseConfig } from "../src/config";

describe("parseConfig", () => {
  describe("with an empty object", () => {
    test("defaults tickets to none", () => {
      expect(parseConfig({}).tickets.adapter).toBe("none");
    });

    test("defaults the code host to github", () => {
      expect(parseConfig({}).codeHost.adapter).toBe("github");
    });
  });

  describe("with the old repos/tracker format", () => {
    test("throws a migration hint", () => {
      expect(() => parseConfig({ repos: {}, tracker: { type: "none" } })).toThrow("old format");
    });
  });

  describe("when a port has no adapter name", () => {
    test("throws naming the port", () => {
      expect(() => parseConfig({ tickets: { jql: "x" } })).toThrow(`"tickets" needs an "adapter"`);
    });
  });
});

describe("buildAdapter", () => {
  describe("with an unknown adapter", () => {
    test("lists the available ones", () => {
      expect(() => buildAdapter("tickets", { adapter: "linear" })).toThrow("Available: jira, command, none");
    });
  });

  describe("with tickets: none", () => {
    test("collects nothing", async () => {
      expect(await buildAdapter("tickets", { adapter: "none" }).collect({ now: 0, env: {} })).toEqual([]);
    });
  });
});
