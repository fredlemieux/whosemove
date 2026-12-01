import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AdapterOptions, PortName } from "./adapters/types";

export interface Config {
  /** Regex (string) matching a ticket key at the start of a branch name. First capture group = key. */
  keyPattern: string;
  staleAfterHours: number;
  cacheTtlSeconds: number;
  worktrees: AdapterOptions;
  codeHost: AdapterOptions;
  tickets: AdapterOptions;
  sessions: AdapterOptions;
}

export const PORTS: PortName[] = ["worktrees", "codeHost", "tickets", "sessions"];

const DEFAULTS: Config = {
  keyPattern: "^(?:[\\w-]+/)?([A-Z][A-Z0-9]+-\\d+)",
  staleAfterHours: 48,
  cacheTtlSeconds: 60,
  worktrees: { adapter: "git", repos: {} },
  codeHost: { adapter: "github" },
  tickets: { adapter: "none" },
  sessions: { adapter: "none" },
};

export const CONFIG_PATH = process.env.WORK_CONFIG ?? join(homedir(), ".config/work/config.json");
export const CACHE_PATH = process.env.WORK_CACHE ?? join(homedir(), ".cache/work/status.json");

/** Fills defaults and checks each port names an adapter. */
export function parseConfig(raw: Record<string, unknown>): Config {
  if ("repos" in raw || "tracker" in raw || "github" in raw) {
    throw new Error(
      `Config uses the old format (repos/github/tracker). Move them under ports: ` +
        `"worktrees": { "adapter": "git", "repos": {...} }, "codeHost": { "adapter": "github", "query": "..." }, ` +
        `"tickets": { "adapter": "jira", ... }. See work.config.example.json.`,
    );
  }
  const cfg = { ...DEFAULTS, ...raw } as Config;
  for (const port of PORTS) {
    if (typeof cfg[port]?.adapter !== "string") throw new Error(`Config "${port}" needs an "adapter" name`);
  }
  return cfg;
}

export function loadConfig(): Config {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error(`No config at ${CONFIG_PATH}. Copy work.config.example.json there.`);
  }
  return parseConfig(JSON.parse(readFileSync(CONFIG_PATH, "utf-8")));
}
