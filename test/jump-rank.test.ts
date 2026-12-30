// How Jump to… ranks what it finds: a plain module the page loads as it is.
import { describe, expect, test } from "bun:test";
import { matchText, rank } from "../web/jump-rank.js";

const labels = (query: string, entries: { key?: string; label: string; also?: string }[]) => rank(query, entries).map((r) => r.entry.label);

describe("matchText", () => {
  describe("a query that is the whole text", () => {
    test("scores highest", () => {
      expect(matchText("chk-2", "CHK-2")!.score).toBeGreaterThan(matchText("chk-2", "CHK-21")!.score);
    });
  });

  describe("a query at the start of the text", () => {
    test("beats one at the start of a later word", () => {
      expect(matchText("gre", "Greenhouse alerts")!.score).toBeGreaterThan(matchText("gre", "Migrate the greeter")!.score);
    });

    test("marks the characters it matched", () => {
      expect(matchText("gre", "Greenhouse")!.at).toEqual([0, 1, 2]);
    });
  });

  describe("a query at the start of a later word", () => {
    test("beats one inside a word", () => {
      expect(matchText("gre", "Migrate the greeter")!.score).toBeGreaterThan(matchText("gre", "Agree a budget")!.score);
    });

    test("marks the word's start, not an earlier match inside a word", () => {
      expect(matchText("gre", "Agree the greeter")!.at).toEqual([10, 11, 12]);
    });
  });

  describe("a query whose letters only come in order", () => {
    test("matches when they're close together", () => {
      expect(matchText("rcpt", "Receipt")).not.toBeNull();
    });

    test("scores below a query inside a word", () => {
      expect(matchText("rcpt", "Receipt")!.score).toBeLessThan(matchText("ceip", "Receipt")!.score);
    });

    test("doesn't match when they're spread across a long text", () => {
      expect(matchText("abc", "a long title that has b and then c")).toBeNull();
    });
  });

  describe("a query with a letter the text hasn't got", () => {
    test("doesn't match", () => {
      expect(matchText("xyz", "Receipt")).toBeNull();
    });
  });
});

describe("rank", () => {
  const entries = [
    { label: "Migrate the greeter service" },
    { label: "Greenhouse humidity alerts" },
    { key: "HBR-104", label: "Payment form" },
    { label: "Great Scott", also: "great-scott" },
  ];

  describe("with an empty query", () => {
    test("keeps every entry, in its order", () => {
      expect(labels("  ", entries)).toEqual(entries.map((e) => e.label));
    });
  });

  describe("with a query", () => {
    test("leaves out what doesn't match", () => {
      expect(labels("humid", entries)).toEqual(["Greenhouse humidity alerts"]);
    });

    test("puts the best match first, keeping ties in their order", () => {
      expect(labels("gre", entries)).toEqual(["Greenhouse humidity alerts", "Great Scott", "Migrate the greeter service"]);
    });

    test("finds an entry by its key", () => {
      expect(labels("hbr-104", entries)).toEqual(["Payment form"]);
    });

    test("finds an entry by its hidden text", () => {
      expect(labels("great-scott", entries)).toEqual(["Great Scott"]);
    });
  });

  describe("with a query of several words", () => {
    test("keeps only entries that match every word", () => {
      expect(labels("greenhouse alerts", entries)).toEqual(["Greenhouse humidity alerts"]);
    });

    test("marks every word in the label", () => {
      expect(rank("green alerts", entries)[0]!.marks.label).toEqual([0, 1, 2, 3, 4, 20, 21, 22, 23, 24, 25]);
    });
  });

  describe("with a query that matches a key and a title equally", () => {
    test("puts the key's match first", () => {
      expect(labels("pay", [{ label: "Payments page" }, { key: "PAY-1", label: "Receipts" }])).toEqual(["Receipts", "Payments page"]);
    });
  });
});
