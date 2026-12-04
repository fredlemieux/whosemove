import { basename } from "node:path";
import { openUrlCommand, run } from "./exec";

/**
 * How a browser's scripting dictionary lets a tab be brought forward, best first:
 * a tab "focus" command (Ardia), a tab "select" command (Arc), the window's "active tab index" (Chrome and
 * most Chromium browsers) or the window's "current tab" (Safari). A browser with none (Firefox) can't be searched.
 */
export type FocusStyle = "focus" | "select" | "active-tab-index" | "current-tab";

/** Reads the focus style from an sdef, or null when the browser can't list and focus tabs. */
export function focusStyle(sdef: string): FocusStyle | null {
  const tab = sdef.match(/<class name="tab"[\s\S]*?<\/class>/)?.[0];
  if (!tab || !/name="URL"/.test(tab)) return null;
  const respondsTo = (cmd: string) => new RegExp(`<responds-to (command|name)="${cmd}"`).test(tab);
  if (respondsTo("focus")) return "focus";
  if (respondsTo("select")) return "select";
  if (/name="active tab index"/.test(sdef)) return "active-tab-index";
  if (/name="current tab"/.test(sdef)) return "current-tab";
  return null;
}

export type OpenTab = { window: number; tab: number; url: string };

/** Lists every tab as "window<TAB>tab<TAB>url" lines, or nothing when the browser isn't running (never launches it). */
export function listScript(bundleId: string): string {
  return `if application id "${bundleId}" is running then
  tell application id "${bundleId}"
    set sep to character id 9
    set out to ""
    repeat with w from 1 to count windows
      set urls to URL of every tab of window w
      repeat with t from 1 to count urls
        set out to out & w & sep & t & sep & (item t of urls as text) & linefeed
      end repeat
    end repeat
    return out
  end tell
end if
return ""`;
}

export function focusScript(bundleId: string, style: FocusStyle, { window: w, tab: t }: OpenTab): string {
  const focus = {
    focus: `focus tab ${t} of window ${w}`,
    select: `select tab ${t} of window ${w}`,
    "active-tab-index": `set active tab index of window ${w} to ${t}\nset index of window ${w} to 1`,
    "current-tab": `set current tab of window ${w} to tab ${t} of window ${w}\nset index of window ${w} to 1`,
  }[style];
  return `tell application id "${bundleId}"\n${focus}\nactivate\nend tell`;
}

export function parseTabs(out: string): OpenTab[] {
  return out.split("\n").flatMap((line) => {
    const [w, t, url] = line.split("\t");
    const window = Number(w), tab = Number(t);
    return url && window > 0 && tab > 0 ? [{ window, tab, url }] : [];
  });
}

/** A link without its query, fragment and trailing slash. */
const bare = (url: string) => url.replace(/[?#].*$/, "").replace(/\/+$/, "");

/** A tab shows the link when it's that page or a page under it: a PR's files or commits tab still counts as the PR. */
export function showsLink(tabUrl: string, url: string): boolean {
  const tab = bare(tabUrl), link = bare(url);
  return tab === link || tab.startsWith(`${link}/`);
}

export function findTab(tabs: OpenTab[], url: string): OpenTab | undefined {
  return tabs.find((t) => showsLink(t.url, url));
}

export type DefaultBrowser = { id: string; path: string };

/** Asks macOS which app opens web links (no Apple events, so no permission prompt). */
const DEFAULT_BROWSER_JXA = `ObjC.import("AppKit");
const url = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.com"));
url.isNil() ? "" : $.NSBundle.bundleWithURL(url).bundleIdentifier.js + "\\t" + url.path.js;`;

export async function defaultBrowser(): Promise<DefaultBrowser | null> {
  const [id, path] = (await run(["osascript", "-l", "JavaScript", "-e", DEFAULT_BROWSER_JXA])).trim().split("\t");
  return id && path ? { id, path } : null;
}

/** The longest a tab lookup may take: the first one can sit behind a macOS permission prompt. */
export const LOOKUP_TIMEOUT_MS = 4_000;

export type LinkDeps = {
  platform: string;
  defaultBrowser(): Promise<DefaultBrowser | null>;
  /** The app's scripting dictionary, or "" when it has none. */
  sdef(appPath: string): Promise<string>;
  osascript(script: string): Promise<string>;
  open(url: string): Promise<void>;
};

/** Dictionaries only change when an app updates, so each is read once per process. */
const sdefs = new Map<string, Promise<string>>();

const realDeps: LinkDeps = {
  platform: process.platform,
  defaultBrowser,
  sdef: (path) => {
    if (!sdefs.has(path)) sdefs.set(path, run(["sdef", path]).catch(() => ""));
    return sdefs.get(path)!;
  },
  osascript: (script) => run(["osascript", "-e", script], { timeoutMs: LOOKUP_TIMEOUT_MS }),
  open: async (url) => void (await run(openUrlCommand(url))),
};

export type LinkResult = { how: "focused" | "opened"; note?: string };

/** Why a tab lookup failed, worded for the person, when it's something they can fix. */
export function lookupNote(error: Error, browser: string): string | undefined {
  if (/-1743|not authori[sz]ed/i.test(error.message))
    return `Opened a new tab: macOS won't let work control ${browser}. Allow it in System Settings → Privacy & Security → Automation to reuse open tabs.`;
  if (/timed out/.test(error.message))
    return `Opened a new tab: ${browser} didn't answer. If macOS is asking on your Mac to let work control it, click Allow to reuse open tabs.`;
  return undefined;
}

/**
 * Opens a link, but on macOS a web link already open in the default browser gets its tab focused instead of a new one.
 * Works with any browser whose scripting dictionary can list and focus tabs; others, and any failure, get a plain open.
 */
export async function openLink(url: string, deps: LinkDeps = realDeps): Promise<LinkResult> {
  openUrlCommand(url); // refuses a link that would be read as an option, before anything runs
  let note: string | undefined;
  if (deps.platform === "darwin" && /^https?:\/\//i.test(url)) {
    let browser = "your browser";
    try {
      const app = await deps.defaultBrowser();
      const style = app && focusStyle(await deps.sdef(app.path));
      if (app && style && /^[\w.-]+$/.test(app.id)) {
        browser = basename(app.path, ".app");
        const tab = findTab(parseTabs(await deps.osascript(listScript(app.id))), url);
        if (tab) {
          await deps.osascript(focusScript(app.id, style, tab));
          return { how: "focused" };
        }
      }
    } catch (e) {
      note = lookupNote(e as Error, browser);
    }
  }
  await deps.open(url);
  return note ? { how: "opened", note } : { how: "opened" };
}
