import { beforeEach, describe, expect, test } from "bun:test";
import { findTab, type LinkDeps, openLink, parseTabs, showsLink } from "../src/adapters/browser";

const PR = "https://github.com/acme/api/pull/12";

describe("showsLink", () => {
  test("matches the same link", () => {
    expect(showsLink(PR, PR)).toBe(true);
  });

  test("matches a page under the link", () => {
    expect(showsLink(`${PR}/files`, PR)).toBe(true);
  });

  test("ignores a fragment and query on the tab", () => {
    expect(showsLink(`${PR}?w=1#discussion_r9`, PR)).toBe(true);
  });

  test("ignores a trailing slash", () => {
    expect(showsLink(`${PR}/`, PR)).toBe(true);
  });

  test("does not match a PR whose number starts the same", () => {
    expect(showsLink(`${PR}3`, PR)).toBe(false);
  });
});

describe("parseTabs", () => {
  test("reads window, tab and url from each line", () => {
    expect(parseTabs(`2\t3\t${PR}\n`)).toEqual([{ window: 2, tab: 3, url: PR }]);
  });

  test("skips lines that aren't a tab", () => {
    expect(parseTabs("\nnonsense\n")).toEqual([]);
  });
});

describe("findTab", () => {
  test("picks the first tab showing the link", () => {
    const tabs = [{ window: 1, tab: 1, url: "https://example.com" }, { window: 2, tab: 4, url: `${PR}/files` }];
    expect(findTab(tabs, PR)).toEqual({ window: 2, tab: 4, url: `${PR}/files` });
  });
});

describe("openLink", () => {
  let scripts: string[];
  let opened: string[];
  let tabs: string;
  let deps: LinkDeps;

  beforeEach(() => {
    scripts = [];
    opened = [];
    tabs = `1\t1\thttps://example.com\n1\t2\t${PR}\n`;
    deps = {
      platform: "darwin",
      defaultBrowser: async () => "com.google.Chrome",
      osascript: async (s) => (scripts.push(s), s.includes("is running") ? tabs : ""),
      open: async (url) => void opened.push(url),
    };
  });

  describe("when the link is already open in the default browser", () => {
    test("reports the tab was focused", async () => {
      expect(await openLink(PR, deps)).toBe("focused");
    });

    test("focuses that tab", async () => {
      await openLink(PR, deps);
      expect(scripts[1]).toContain("set active tab index of window 1 to 2");
    });

    test("doesn't open a new one", async () => {
      await openLink(PR, deps);
      expect(opened).toEqual([]);
    });
  });

  describe("when no tab shows the link", () => {
    beforeEach(() => {
      tabs = "1\t1\thttps://example.com\n";
    });

    test("opens it", async () => {
      await openLink(PR, deps);
      expect(opened).toEqual([PR]);
    });
  });

  describe("when the default browser can't be scripted", () => {
    beforeEach(() => {
      deps.defaultBrowser = async () => "org.mozilla.firefox";
    });

    test("opens without looking for a tab", async () => {
      await openLink(PR, deps);
      expect(scripts).toEqual([]);
    });
  });

  describe("when looking for the tab fails", () => {
    beforeEach(() => {
      deps.osascript = async () => {
        throw new Error("not authorised to send Apple events");
      };
    });

    test("falls back to opening it", async () => {
      await openLink(PR, deps);
      expect(opened).toEqual([PR]);
    });
  });

  describe("when the link isn't a web page", () => {
    test("opens it without looking for a tab", async () => {
      await openLink("conductor://workspace?id=1", deps);
      expect(scripts).toEqual([]);
    });
  });

  describe("off macOS", () => {
    beforeEach(() => {
      deps.platform = "linux";
    });

    test("opens without looking for a tab", async () => {
      await openLink(PR, deps);
      expect(scripts).toEqual([]);
    });
  });

  describe("when the link would be read as an option", () => {
    test("refuses it", async () => {
      await expect(openLink("-a Calculator", deps)).rejects.toThrow('can\'t start with "-"');
    });
  });
});
