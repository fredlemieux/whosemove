import { homedir } from "node:os";
import { join } from "node:path";
import { openUrlCommand, run } from "./exec";

/** How to drive one scriptable macOS browser: list its tabs, and focus one by window and tab index. */
type Browser = { focus(window: number, tab: number): string };

const chromium: Browser = {
  focus: (w, t) => `set active tab index of window ${w} to ${t}\nset index of window ${w} to 1`,
};

/** Browsers whose open tabs can be searched, by bundle id. Others always get a fresh open. */
export const BROWSERS: Record<string, Browser> = {
  "com.ardia.browser": { focus: (w, t) => `focus tab ${t} of window ${w}` },
  "com.google.Chrome": chromium,
  "com.brave.Browser": chromium,
  "com.microsoft.edgemac": chromium,
  "com.vivaldi.Vivaldi": chromium,
  "com.apple.Safari": {
    focus: (w, t) => `set current tab of window ${w} to tab ${t} of window ${w}\nset index of window ${w} to 1`,
  },
};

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

export function focusScript(bundleId: string, tab: OpenTab): string {
  return `tell application id "${bundleId}"\n${BROWSERS[bundleId]!.focus(tab.window, tab.tab)}\nactivate\nend tell`;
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

const LS_PREFS = join(homedir(), "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist");

/** The bundle id of the default https handler, or null when macOS hasn't recorded one (Safari then). */
export async function defaultBrowser(): Promise<string | null> {
  const prefs = JSON.parse(await run(["plutil", "-convert", "json", "-o", "-", LS_PREFS])) as {
    LSHandlers?: { LSHandlerURLScheme?: string; LSHandlerRoleAll?: string }[];
  };
  return prefs.LSHandlers?.find((h) => h.LSHandlerURLScheme === "https")?.LSHandlerRoleAll ?? null;
}

export type LinkDeps = {
  platform: string;
  defaultBrowser(): Promise<string | null>;
  osascript(script: string): Promise<string>;
  open(url: string): Promise<void>;
};

const realDeps: LinkDeps = {
  platform: process.platform,
  defaultBrowser,
  osascript: (script) => run(["osascript", "-e", script]),
  open: async (url) => void (await run(openUrlCommand(url))),
};

/**
 * Opens a link, but on macOS a web link already open in the default browser gets its tab focused instead of a new one.
 * Anything that goes wrong looking for the tab falls back to a plain open.
 */
export async function openLink(url: string, deps: LinkDeps = realDeps): Promise<"focused" | "opened"> {
  openUrlCommand(url); // refuses a link that would be read as an option, before anything runs
  if (deps.platform === "darwin" && /^https?:\/\//i.test(url)) {
    try {
      const id = (await deps.defaultBrowser()) ?? "com.apple.Safari";
      if (BROWSERS[id]) {
        const tab = findTab(parseTabs(await deps.osascript(listScript(id))), url);
        if (tab) {
          await deps.osascript(focusScript(id, tab));
          return "focused";
        }
      }
    } catch {
      // fall through to a fresh open
    }
  }
  await deps.open(url);
  return "opened";
}
