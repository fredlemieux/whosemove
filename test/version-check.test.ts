import { beforeEach, describe, expect, test } from "bun:test";
import { versionCheck, type VersionCheckOptions } from "../src/serve/version-check";

describe("the version check", () => {
  let fetches: number;
  let shown: number;
  let options: VersionCheckOptions;
  let check: (fetchNow: boolean) => Promise<void>;

  beforeEach(() => {
    fetches = 0;
    shown = 0;
    options = {
      off: false,
      due: () => false,
      fetch: async () => void fetches++,
      show: async () => void shown++,
    };
    check = versionCheck(options);
  });

  describe("asked to fetch now (Refresh pressed)", () => {
    test("asks GitHub", async () => {
      await check(true);
      expect(fetches).toBe(1);
    });

    test("shows what GitHub said", async () => {
      await check(true);
      expect(shown).toBe(1);
    });
  });

  describe("on a timer, within a day of the last fetch", () => {
    test("doesn't ask GitHub", async () => {
      await check(false);
      expect(fetches).toBe(0);
    });

    test("still shows a local update", async () => {
      await check(false);
      expect(shown).toBe(1);
    });
  });

  describe("on a timer, a day after the last fetch", () => {
    beforeEach(() => {
      options.due = () => true;
      check = versionCheck(options);
    });

    test("asks GitHub", async () => {
      await check(false);
      expect(fetches).toBe(1);
    });
  });

  describe("with update checks off", () => {
    beforeEach(() => {
      options.off = true;
      check = versionCheck(options);
    });

    test("doesn't ask GitHub even when asked to fetch now", async () => {
      await check(true);
      expect(fetches).toBe(0);
    });
  });

  describe("when GitHub can't be reached", () => {
    beforeEach(() => {
      options.fetch = async () => {
        if (fetches++ === 0) throw new Error("Could not resolve host: github.com");
      };
      check = versionCheck(options);
    });

    test("doesn't reject", async () => {
      expect(await check(true)).toBeUndefined();
    });

    test("asks GitHub again on the next check", async () => {
      await check(true);
      await check(true);
      expect(fetches).toBe(2);
    });
  });

  describe("asked again while GitHub is being asked", () => {
    let answer: () => void;

    beforeEach(() => {
      options.fetch = () => {
        fetches++;
        return new Promise<void>((resolve) => (answer = resolve));
      };
      check = versionCheck(options);
    });

    test("shares the fetch already running", async () => {
      const first = check(true);
      const second = check(true);
      answer();
      await Promise.all([first, second]);
      expect(fetches).toBe(1);
    });

    test("waits for that fetch before showing", async () => {
      const first = check(true);
      const second = check(true);
      await Promise.resolve();
      expect(shown).toBe(0);
      answer();
      await Promise.all([first, second]);
    });

    test("asks GitHub afresh once that fetch is done", async () => {
      const first = check(true);
      answer();
      await first;
      const second = check(true);
      answer();
      await second;
      expect(fetches).toBe(2);
    });
  });
});
