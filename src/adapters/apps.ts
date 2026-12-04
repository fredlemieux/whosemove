import type { Session } from "../types";
import { conductorApp, CONDUCTOR_URL } from "./conductor";
import type { AdapterOptions } from "./types";

/**
 * A desktop app that agents run inside, such as Conductor. The sessions adapter still finds the agents
 * (through the Claude Code hook); an app only recognises its own by folder and says how to open each one.
 */
export interface SessionApp {
  /** The app's agent running in `cwd`, or undefined when that folder isn't one of its own. */
  find(cwd: string): AppMatch | undefined;
}

export interface AppMatch {
  name: string;
  /** Opens the agent in the app. Must match the app's pattern in APP_URLS. */
  url: string;
  /** The app's own name for it, shown in place of the folder. */
  title?: string;
  archived?: boolean;
}

export const APPS: Record<string, () => SessionApp> = { conductor: conductorApp };

/** The only links `work` opens for an app: anything else in a snapshot is refused. */
export const APP_URLS: RegExp[] = [CONDUCTOR_URL];
export const isAppUrl = (url: string) => APP_URLS.some((p) => p.test(url));

/** The apps named in `sessions.apps` (default: every app; each finds nothing when it isn't installed). */
export function appsFor(opts: AdapterOptions): SessionApp[] {
  const names = Array.isArray(opts.apps) ? (opts.apps as string[]) : Object.keys(APPS);
  return names.map((n) => {
    const app = APPS[n];
    if (!app) throw new Error(`Unknown session app "${n}". Available: ${Object.keys(APPS).join(", ")}`);
    return app();
  });
}

/**
 * Gives each agent that has no terminal tab of its own the link of the app it runs in.
 * Agents in a tab are left alone: the sessions adapter can already show and type into them.
 * Every chat in an app workspace leaves its own hook record, but they all open the same place,
 * so each link keeps one agent: the one waiting on you, else the most recent.
 */
export function withApps(sessions: Session[], apps: SessionApp[]): Session[] {
  if (!apps.length) return sessions;
  const linked = sessions.map((s) => {
    if (s.surfaceId || s.workspaceRef) return s;
    for (const app of apps) {
      const m = app.find(s.cwd);
      if (!m) continue;
      return { ...s, title: m.title || s.title, app: { name: m.name, url: m.url, ...(m.archived ? { archived: true } : {}) } };
    }
    return s;
  });
  const best = new Map<string, Session>();
  for (const s of linked) {
    if (!s.app) continue;
    const prev = best.get(s.app.url);
    if (!prev || rank(s) > rank(prev)) best.set(s.app.url, s);
  }
  return linked.filter((s) => !s.app || best.get(s.app.url) === s);
}

const rank = (s: Session) => (s.waiting ? 1e15 : 0) + (s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0);
