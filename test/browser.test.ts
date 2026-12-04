import { beforeEach, describe, expect, test } from "bun:test";
import { findTab, focusScript, focusStyle, type LinkDeps, lookupNote, openLink, parseTabs, showsLink } from "../src/adapters/browser";

const PR = "https://github.com/acme/api/pull/12";

// Trimmed from the dictionaries real browsers ship (sdef <app>).
const SDEF = {
  chrome: `<class name="window"><property name="active tab index" type="integer"/></class>
<class name="tab"><property name="URL" type="text"/></class>`,
  safari: `<class name="window"><property name="current tab" type="tab"/></class>
<class name="tab"><property name="URL" type="text"/></class>`,
  arc: `<class name="window"><property name="index" type="integer"/></class>
<class name="tab"><property name="URL" type="text"/><responds-to command="select"></responds-to></class>
<class name="space"><responds-to command="focus"></responds-to></class>`,
  ardia: `<class name="window"><property name="active tab index" type="integer"/></class>
<class name="tab"><property name="URL" type="text"/><responds-to command="focus"></responds-to></class>`,
  firefox: `<class name="window"><property name="index" type="integer"/></class>`,
};

describe("focusStyle", () => {
  test("uses the window's active tab index in Chrome-like browsers", () => {
    expect(focusStyle(SDEF.chrome)).toBe("active-tab-index");
  });

  test("uses the window's current tab in Safari", () => {
    expect(focusStyle(SDEF.safari)).toBe("current-tab");
  });

  test("selects the tab in a browser whose tabs respond to select", () => {
    expect(focusStyle(SDEF.arc)).toBe("select");
  });

  test("prefers a tab focus command over the window's active tab index", () => {
    expect(focusStyle(SDEF.ardia)).toBe("focus");
  });

  test("gives up on a browser that can't script its tabs", () => {
    expect(focusStyle(SDEF.firefox)).toBeNull();
  });

  test("gives up on an app with no dictionary", () => {
    expect(focusStyle("")).toBeNull();
  });
});

describe("focusScript", () => {
  test("raises the tab's window in a Chrome-like browser", () => {
    expect(focusScript("com.google.Chrome", "active-tab-index", { window: 2, tab: 3, url: PR })).toContain("set index of window 2 to 1");
  });

  test("brings the browser to the front", () => {
    expect(focusScript("company.thebrowser.Browser", "select", { window: 1, tab: 4, url: PR })).toContain("activate");
  });
});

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

describe("lookupNote", () => {
  test("explains where to allow it when macOS refused", () => {
    expect(lookupNote(new Error("osascript -e failed (1): Not authorised to send Apple events to Ardia. (-1743)"), "Ardia")).toContain("Privacy & Security → Automation");
  });

  test("points at a waiting permission prompt when the browser didn't answer", () => {
    expect(lookupNote(new Error("osascript -e timed out after 4000ms"), "Ardia")).toContain("click Allow");
  });

  test("stays quiet about other failures", () => {
    expect(lookupNote(new Error("osascript -e failed (1): syntax error"), "Ardia")).toBeUndefined();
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
      defaultBrowser: async () => ({ id: "com.google.Chrome", path: "/Applications/Google Chrome.app" }),
      sdef: async () => SDEF.chrome,
      osascript: async (s) => (scripts.push(s), s.includes("is running") ? tabs : ""),
      open: async (url) => void opened.push(url),
    };
  });

  describe("when the link is already open in the default browser", () => {
    test("reports the tab was focused", async () => {
      expect((await openLink(PR, deps)).how).toBe("focused");
    });

    test("focuses that tab the way the browser's dictionary allows", async () => {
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

    test("has nothing to tell the person", async () => {
      expect((await openLink(PR, deps)).note).toBeUndefined();
    });
  });

  describe("when the default browser can't script its tabs", () => {
    beforeEach(() => {
      deps.sdef = async () => SDEF.firefox;
    });

    test("opens without looking for a tab", async () => {
      await openLink(PR, deps);
      expect(scripts).toEqual([]);
    });
  });

  describe("when macOS won't let work control the browser", () => {
    beforeEach(() => {
      deps.osascript = async () => {
        throw new Error("osascript -e failed (1): Not authorised to send Apple events to Google Chrome. (-1743)");
      };
    });

    test("falls back to opening it", async () => {
      await openLink(PR, deps);
      expect(opened).toEqual([PR]);
    });

    test("says how to allow it, naming the browser", async () => {
      expect((await openLink(PR, deps)).note).toContain("won't let work control Google Chrome");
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
