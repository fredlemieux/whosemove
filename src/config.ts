import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AdapterOptions, PortName } from "./adapters/types";
import { parseTools, type ToolsConfig } from "./serve/tools";
import type { Focus, NeedKind, Station, StationSignal } from "./types";

export interface AgentConfig {
  /** Shell command that starts the agent. {prompt}, {promptFile}, {worktree}, {launchDir} are filled shell-quoted. */
  command: string;
  /** Where the agent starts. Default: the work directory (the PR's checkout or the repo). */
  launchDir?: string;
}

export interface CheckoutConfig {
  /** none: use the repo as it is. worktree: a git worktree per PR. command: your own script prints the path. */
  strategy: "none" | "worktree" | "command";
  /** worktree: where new worktrees go. {repoName} {branch} {number} filled. Default ~/dev/worktrees/{repoName}/{branch}. */
  path?: string;
  /** command: shell command line; {repo} {number} {branch} {url} {kind} filled; last stdout line = path. */
  run?: string;
  /** "owner/name" -> local clone, when the repo name alone doesn't match worktrees.repos. */
  repos?: Record<string, string>;
}

/**
 * Prompt per kind of need. null = no session for that kind. Placeholders: {url} {repo} {number}
 * {branch} {key} {title} {author} {worktree}, and {where}: a sentence saying whether the PR's code
 * is actually checked out at {worktree} or how to read it without switching branches.
 */
export type Playbooks = Partial<Record<NeedKind, string | null>>;

export const DEFAULT_PLAYBOOKS: Playbooks = {
  review:
    'Review pull request {url} ({repo} #{number} by {author}): "{title}". {where} ' +
    "Summarise what it changes, then list concrete issues by severity with file:line references. " +
    "Do not post comments or push anything; report back to me.",
  "review-approved":
    "Pull request {url} is already approved by someone else. Skim it for anything the approver may have missed and report back. Do not post comments.",
  "bot-changes":
    'A code-review bot requested changes on my pull request {url}: "{title}". {where} ' +
    "Work through each of its unresolved comments: fix the ones that are right, and reply briefly to the ones that are not, saying why. " +
    "Run the tests and summarise what you changed and what you pushed back on. Do not push until I confirm.",
  changes:
    'Reviewers requested changes on my pull request {url}: "{title}". {where} ' +
    "Read the review comments, address each one, run the tests, and summarise what you changed. Do not push until I confirm.",
  conflicts:
    'My pull request {url}: "{title}" has merge conflicts with its base branch. {where} ' +
    "Merge the base branch in, resolve each conflict keeping both sides' intent, run the tests, and summarise how you resolved each one. Do not push until I confirm.",
  ci:
    "CI is failing on my pull request {url}. {where} " +
    "Find the failing check, reproduce it locally, fix it, and summarise. Do not push until I confirm.",
};

export interface Config {
  /** Regex (string) matching a ticket key at the start of a branch name. First capture group = key. */
  keyPattern: string;
  staleAfterHours: number;
  cacheTtlSeconds: number;
  worktrees: AdapterOptions;
  codeHost: AdapterOptions;
  tickets: AdapterOptions;
  sessions: AdapterOptions;
  /** Past agent sessions, so a factory ticket lists the ones that worked on it. Read with the factories. */
  history: AdapterOptions;
  /** Features (factories) laid out in waves, each read from its own source on its own schedule. */
  features: FeatureConfig[];
  agent: AgentConfig;
  checkout: CheckoutConfig;
  playbooks: Playbooks;
  /** Approvals after which my review is optional: a number, or { "owner/name": n, "*": default }. */
  requiredApprovals: number | Record<string, number>;
  /** Check once a day, in the background, whether a newer version is available. */
  updateCheck: boolean;
  /** `work serve`: the dashboard for a tablet or phone. */
  serve: ServeConfig;
  /** Other local web apps the dashboard links to or shows, by id (see src/serve/tools.ts). */
  tools: ToolsConfig;
  /** Named slices of the work, e.g. work and side projects, in config order (see src/focus.ts). None: no switcher. */
  focus: Focus[];
}

/** One feature (a factory, to the person): its name, the adapter that reads it and that adapter's options, how often to read it, and its stations. */
export type FeatureConfig = AdapterOptions & {
  name: string;
  /** How often `work serve` reads it again while someone is watching. Default 300. */
  refreshSeconds: number;
  /** The stations its tickets pass through. Default: the ones whosemove can see for itself (DEFAULT_STATIONS). */
  stations?: Station[];
  /** The focuses it shows in, whatever its tickets' repos say. */
  focus?: string[];
};

const FEATURE_REFRESH_SECONDS = 300;
/** Below this a feature's source would be read more often than the ports, for little gain. */
const MIN_FEATURE_REFRESH_SECONDS = 30;

const SIGNALS: StationSignal[] = ["worktree", "pr", "review", "approved"];

/** Options a feature takes from the tickets port when both use the same adapter, so the connection is set once. */
const SHARED_CONNECTION = ["baseUrl", "envFile", "env"];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function parseStation(raw: unknown, i: number, fail: (why: string) => Error): Station {
  const name = isObject(raw) ? raw.name : undefined;
  if (!isObject(raw) || typeof name !== "string" || !name.trim()) throw fail(`station ${i + 1} needs a "name"`);
  const { gate, signals } = raw;
  if (gate !== undefined && typeof gate !== "boolean") throw fail(`station "${name}" has a gate that isn't true or false`);
  if (signals !== undefined && !Array.isArray(signals)) throw fail(`station "${name}" signals must be a list`);
  const unknown = signals?.find((x: unknown) => !SIGNALS.includes(x as StationSignal));
  if (unknown !== undefined) throw fail(`station "${name}" has an unknown signal ${JSON.stringify(unknown)} (known: ${SIGNALS.join(", ")})`);
  return { name, ...(gate !== undefined && { gate }), ...(signals !== undefined && { signals: signals as StationSignal[] }) };
}

function parseStations(raw: unknown, feature: string): Station[] {
  const fail = (why: string) => new Error(`Factory "${feature}": ${why}`);
  if (!Array.isArray(raw)) throw fail("stations must be a list");
  const names = new Set<string>();
  return raw.map((s, i) => {
    const station = parseStation(s, i, fail);
    if (names.has(station.name)) throw fail(`two stations are named "${station.name}"`);
    names.add(station.name);
    return station;
  });
}

/** A factory's own focus: one name or a list, each a focus the config has. */
function parseFeatureFocus(raw: unknown, feature: string, focuses: readonly string[]): string[] {
  const names = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(names) || !names.length || names.some((n) => typeof n !== "string")) throw new Error(`Factory "${feature}": focus must be a focus's name, or a list of them`);
  const unknown = names.find((n) => !focuses.includes(n));
  if (unknown !== undefined) throw new Error(`Factory "${feature}": no focus called "${unknown}" (configured: ${focuses.join(", ") || "none"})`);
  return names;
}

/** Checks the features and fills each one's defaults, and its connection from the tickets port when they share an adapter. */
export function parseFeatures(raw: unknown, tickets: AdapterOptions, focuses: readonly string[] = []): FeatureConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`Config "features" must be a list`);
  const names = new Set<string>();
  return raw.map((f: unknown, i) => {
    const name = isObject(f) ? f.name : undefined;
    if (!isObject(f) || typeof name !== "string" || !name.trim()) throw new Error(`Factory ${i + 1} in "features" needs a "name"`);
    const { adapter, refreshSeconds = FEATURE_REFRESH_SECONDS, stations, focus, ...options } = f;
    if (typeof adapter !== "string") throw new Error(`Factory "${name}" needs an "adapter" name`);
    if (names.has(name)) throw new Error(`Two factories are named "${name}"`);
    names.add(name);
    if (typeof refreshSeconds !== "number" || !(refreshSeconds >= MIN_FEATURE_REFRESH_SECONDS)) {
      throw new Error(`Factory "${name}": refreshSeconds must be a number of seconds, at least ${MIN_FEATURE_REFRESH_SECONDS} (got ${JSON.stringify(refreshSeconds)})`);
    }
    const shared = adapter === tickets.adapter ? Object.fromEntries(SHARED_CONNECTION.filter((k) => k in tickets).map((k) => [k, tickets[k]])) : {};
    return {
      ...shared, ...options, name, adapter, refreshSeconds,
      ...(stations !== undefined && { stations: parseStations(stations, name) }),
      ...(focus !== undefined && { focus: parseFeatureFocus(focus, name, focuses) }),
    };
  });
}

/** The keys a focus's object form takes. */
const FOCUS_KEYS = ["repos", "noRepo", "tickets"];
/** "owner/name" (either part a glob), or a local repo's bare name. */
const REPO_PATTERN = /^[^\s/]+(\/[^\s/]+)?$/;

/** One focus: a list of repo matchers, or { repos?, noRepo?, tickets? }. It has to claim something. */
function parseOneFocus(name: string, raw: unknown): Focus {
  const fail = (why: string) => new Error(`Focus "${name}": ${why}`);
  const spec = Array.isArray(raw) ? { repos: raw } : raw;
  if (!isObject(spec)) throw fail(`must be a list of repos, or an object like { "repos": [...], "noRepo": true }`);
  const unknown = Object.keys(spec).find((k) => !FOCUS_KEYS.includes(k));
  if (unknown !== undefined) throw fail(`unknown key "${unknown}" (known: ${FOCUS_KEYS.join(", ")})`);
  const { repos = [], noRepo = false, tickets = false } = spec;
  if (!Array.isArray(repos)) throw fail("repos must be a list");
  const bad = repos.find((r: unknown) => typeof r !== "string" || !REPO_PATTERN.test(r));
  if (bad !== undefined) throw fail(`${JSON.stringify(bad)} isn't a repo: use "owner/name" or "owner/*" for a code-host repo, or a local repo's name`);
  if (typeof noRepo !== "boolean") throw fail("noRepo must be true or false");
  if (typeof tickets !== "boolean") throw fail("tickets must be true or false");
  if (!repos.length && !noRepo && !tickets) throw fail("claims nothing: give it repos, noRepo or tickets");
  return { name, repos: repos as string[], noRepo, tickets };
}

/** Checks the focuses and keeps them in config order. */
export function parseFocus(raw: unknown): Focus[] {
  if (raw === undefined) return [];
  if (!isObject(raw)) throw new Error(`Config "focus" must be an object of named focuses, e.g. { "work": ["acme/*"] }`);
  return Object.entries(raw).map(([name, spec]) => {
    if (!name.trim()) throw new Error(`Config "focus" has a focus with no name`);
    if (name.trim().toLowerCase() === "all") throw new Error(`Config "focus": "${name}" is taken, by the switcher's All`);
    return parseOneFocus(name, spec);
  });
}

export interface ServeConfig {
  /**
   * Address to listen on. Default 127.0.0.1 (this machine only).
   * "tailscale-https" = this machine only, plus https://<machine>.<tailnet>.ts.net via `tailscale serve`
   * (HTTPS lets the page keep the tablet's screen awake). "tailscale" = plain http on the Tailscale IPv4.
   */
  host: string;
  port: number;
  /** How often the slow ports (code host, tickets, worktrees) are re-collected. Sessions update live. */
  refreshSeconds: number;
  /** Minutes without activity before an agent that isn't waiting folds into the dashboard's "quiet" row. */
  quietAfterMinutes: number;
  /** An Easter egg: a factory's page offers the Orbit chart beside God's-eye. Off by default. */
  orbit: boolean;
  /** The focus a page opens on until it picks one of its own. Default: All. */
  focus?: string;
}

/** Flags that take several values: anything after them, up to the next flag or --, is theirs. */
const VARIADIC_FLAGS = ["--add-dir", "--allowed-tools", "--allowedTools", "--disallowed-tools", "--disallowedTools", "--mcp-config", "--betas"];

/** The variadic flag that would swallow {prompt} in an agent command, if any. */
export function promptSwallowedBy(command: string): string | undefined {
  const tokens = command.trim().split(/\s+/);
  const at = tokens.findIndex((t) => t.includes("{prompt}"));
  for (let i = at - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t === "--") return undefined;
    if (t.startsWith("-")) return VARIADIC_FLAGS.includes(t.split("=")[0]!) && !t.includes("=") ? t : undefined;
  }
  return undefined;
}

export const PORTS: PortName[] = ["worktrees", "codeHost", "tickets", "sessions", "history"];

const DEFAULTS: Config = {
  keyPattern: "^(?:[\\w-]+/)?([A-Z][A-Z0-9]+-\\d+)",
  staleAfterHours: 48,
  cacheTtlSeconds: 60,
  worktrees: { adapter: "git", repos: {} },
  codeHost: { adapter: "github" },
  tickets: { adapter: "none" },
  sessions: { adapter: "none" },
  history: { adapter: "claude-transcripts" },
  features: [],
  agent: { command: "claude {prompt}" },
  checkout: { strategy: "none" },
  playbooks: DEFAULT_PLAYBOOKS,
  requiredApprovals: 1,
  updateCheck: true,
  serve: { host: "127.0.0.1", port: 7777, refreshSeconds: 60, quietAfterMinutes: 60, orbit: false },
  tools: {},
  focus: [],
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
  cfg.agent = { ...DEFAULTS.agent, ...(raw.agent as object | undefined) };
  cfg.checkout = { ...DEFAULTS.checkout, ...(raw.checkout as object | undefined) };
  cfg.playbooks = { ...DEFAULT_PLAYBOOKS, ...(raw.playbooks as object | undefined) };
  cfg.serve = { ...DEFAULTS.serve, ...(raw.serve as object | undefined) };
  cfg.tools = parseTools(raw.tools);
  cfg.focus = parseFocus(raw.focus);
  const focuses = cfg.focus.map((f) => f.name);
  cfg.features = parseFeatures(raw.features, cfg.tickets, focuses);
  const quiet = cfg.serve.quietAfterMinutes;
  if (typeof quiet !== "number" || !(quiet > 0)) throw new Error(`serve.quietAfterMinutes must be a number of minutes above 0 (got ${JSON.stringify(quiet)})`);
  if (typeof cfg.serve.orbit !== "boolean") throw new Error(`serve.orbit must be true or false (got ${JSON.stringify(cfg.serve.orbit)})`);
  if (cfg.serve.focus !== undefined && !focuses.includes(cfg.serve.focus)) {
    throw new Error(`serve.focus: no focus called ${JSON.stringify(cfg.serve.focus)} (configured: ${focuses.join(", ") || "none"})`);
  }
  if (!["none", "worktree", "command"].includes(cfg.checkout.strategy)) {
    throw new Error(`checkout.strategy must be none, worktree or command (got "${cfg.checkout.strategy}")`);
  }
  if (cfg.checkout.strategy === "command" && !cfg.checkout.run) throw new Error(`checkout.strategy "command" needs checkout.run`);
  if (typeof cfg.agent.command !== "string" || !cfg.agent.command.trim()) throw new Error(`agent.command must be a command line`);
  const swallowed = promptSwallowedBy(cfg.agent.command);
  if (swallowed) {
    throw new Error(
      `agent.command puts {prompt} right after ${swallowed}, which takes several values, so the prompt would be read as one of them. ` +
        `Put {prompt} first (e.g. "claude {prompt} ${swallowed} {worktree}") or add -- before it.`,
    );
  }
  return cfg;
}

/** Approvals needed for a repo under the config's requiredApprovals. */
export function approvalsFor(cfg: Pick<Config, "requiredApprovals">, repo: string): number {
  const r = cfg.requiredApprovals;
  return typeof r === "number" ? r : (r[repo] ?? r["*"] ?? 1);
}

export function loadConfig(): Config {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error(`No config at ${CONFIG_PATH}. Copy work.config.example.json there.`);
  }
  return parseConfig(JSON.parse(readFileSync(CONFIG_PATH, "utf-8")));
}
