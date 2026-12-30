import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { approvalsFor, CACHE_PATH, type Config, type FeatureConfig } from "./config";
import { adapterEnv } from "./adapters/env";
import { appsFor, withApps } from "./adapters/apps";
import { buildAdapter } from "./adapters/registry";
import type { AdapterContext, AdapterOptions, PastSession, PortName, Ports, TicketSource } from "./adapters/types";
import { buildSnapshot } from "./engine";
import { buildFeatures } from "./features";
import { linkSessions, readLedger } from "./launch/ledger";
import { pastSessionMatcher } from "./past-sessions";
import { type FeatureGraph, type PullRequest, SCHEMA_VERSION, type Session, type Snapshot, type Ticket, type Worktree } from "./types";

async function attempt<T>(label: string, errors: string[], fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    errors.push(`${label}: ${(e as Error).message}`);
    return fallback;
  }
}

export interface Wired<P extends PortName> {
  adapter: Ports[P];
  ctx: AdapterContext;
  label: string;
}

/** Builds one port's adapter with its own environment (envFile is per adapter). */
export function wire<P extends PortName>(port: P, opts: AdapterOptions, now = Date.now()): Wired<P> {
  return { adapter: buildAdapter(port, opts), ctx: { now, env: adapterEnv(opts) }, label: `${port} (${opts.adapter})` };
}

/** Wires a port, turning a config error into a collection error instead of a crash. */
function tryWire<P extends PortName>(port: P, cfg: Config, now: number, errors: string[]): Wired<P> | null {
  try {
    return wire(port, cfg[port], now);
  } catch (e) {
    errors.push(`${port} (${cfg[port].adapter}): ${(e as Error).message}`);
    return null;
  }
}

/** Raw port results, kept separately so one port can be refreshed without the others. */
export interface Inputs {
  worktrees: Worktree[];
  prs: { myPrs: PullRequest[]; reviewRequests: PullRequest[]; viewer?: string };
  tickets: Ticket[];
  sessions: Session[];
  /** Past agent sessions, read with the features, since only a factory's tickets list them. */
  history: PastSession[];
  /** Each feature's last read, by name. */
  features: Record<string, FeatureRead>;
  browseUrl?: string;
  /** Collection errors by port, so a partial refresh replaces only its own. */
  errors: Partial<Record<PortName, string[]>>;
}

/** One feature's last read: what it gave, or why it failed, keeping what the read before gave. */
export interface FeatureRead {
  graph?: FeatureGraph;
  error?: string;
}

/** What one read covers: these ports, and every feature, none, or the ones named. */
export interface ReadScope {
  ports: readonly PortName[];
  features: "all" | "none" | readonly string[];
}

/** The ports a read's scope names. Not `history`: that is read with the factories (see collectInputs). */
export const ALL_PORTS: readonly PortName[] = ["worktrees", "codeHost", "tickets", "sessions"];
/** Every port and every feature: a full Refresh now. */
export const EVERYTHING: ReadScope = { ports: ALL_PORTS, features: "all" };
/** Every port and no feature: what the CLI shows, and `work serve`'s timed read of the ports. */
export const PORTS_ONLY: ReadScope = { ports: ALL_PORTS, features: "none" };

export const readsEveryPort = (scope: ReadScope) => ALL_PORTS.every((p) => scope.ports.includes(p));

/** The features, of those named, that a read covers. */
export function featuresIn(scope: ReadScope, names: readonly string[]): string[] {
  if (scope.features === "all") return [...names];
  if (scope.features === "none") return [];
  const picked = scope.features;
  return names.filter((n) => picked.includes(n));
}

const EMPTY: Inputs = { worktrees: [], prs: { myPrs: [], reviewRequests: [] }, tickets: [], sessions: [], history: [], features: {}, errors: {} };

/** Each feature's adapter, built once, so what it learns about its source (e.g. Jira's field ids) lasts between reads. */
const featureAdapters = new WeakMap<FeatureConfig, TicketSource>();

function featureAdapter(f: FeatureConfig): TicketSource {
  let adapter = featureAdapters.get(f);
  if (!adapter) {
    adapter = buildAdapter("tickets", f);
    featureAdapters.set(f, adapter);
  }
  return adapter;
}

/** Reads one feature through its adapter's features(). A failure keeps the graph the read before gave, if any. */
async function readFeature(f: FeatureConfig, now: number, prev: FeatureRead | undefined): Promise<FeatureRead> {
  try {
    const adapter = featureAdapter(f);
    if (!adapter.features) throw new Error(`the "${f.adapter}" adapter can't read a factory`);
    return { graph: { ...(await adapter.features({ now, env: adapterEnv(f) })), name: f.name } };
  } catch (e) {
    const kept = prev?.graph;
    return { ...(kept && { graph: kept }), error: `Couldn't read it (${f.adapter}): ${(e as Error).message}${kept ? "; showing the last read that worked" : ""}` };
  }
}

/** One history config's reads: the one running, if any, and what the last one gave. */
interface HistoryReads {
  running?: Promise<void>;
  /** What the last read that worked found. */
  latest?: PastSession[];
  /** The last read's errors. */
  errors: string[];
}

/** By the history config, so reads of the same config share them, as the server's reads do. */
const historyReads = new WeakMap<AdapterOptions, HistoryReads>();

/**
 * Starts a read of the history port, unless one is running already; resolves when the running read ends. A read that
 * fails keeps what the last one that worked found.
 */
function readHistory(cfg: Config, now: number): Promise<void> {
  let reads = historyReads.get(cfg.history);
  if (!reads) historyReads.set(cfg.history, (reads = { errors: [] }));
  const own = reads;
  own.running ??= (async () => {
    const errors: string[] = [];
    const w = tryWire("history", cfg, now, errors);
    const found = w && (await attempt(w.label, errors, () => w.adapter.collect(w.ctx), undefined));
    if (found) own.latest = found;
    own.errors = errors;
  })().finally(() => (own.running = undefined));
  return own.running;
}

export interface CollectOptions {
  /**
   * Wait for the history read a factory read starts. Default true. The server doesn't: a first read of every
   * transcript can take a minute, so the factory shows at once, and its past sessions join it on a later read.
   */
  waitForHistory?: boolean;
}

/** Collects what `scope` covers (everything by default), keeping `prev` for the rest. */
export async function collectInputs(cfg: Config, scope: ReadScope = EVERYTHING, prev: Inputs = EMPTY, opts: CollectOptions = {}): Promise<Inputs> {
  const now = Date.now();
  const next: Inputs = { ...prev, errors: { ...prev.errors } };
  const picked = new Set(featuresIn(scope, cfg.features.map((f) => f.name)));
  const reads = Promise.all(cfg.features.filter((f) => picked.has(f.name)).map(async (f) => [f.name, await readFeature(f, now, prev.features[f.name])] as const));
  // Past sessions only show on a factory's tickets, so they are read whenever a factory is.
  const history = picked.size ? readHistory(cfg, now) : undefined;
  await Promise.all(scope.ports.map(async (port) => {
    const errors: string[] = [];
    const w = tryWire(port, cfg, now, errors);
    if (w) {
      switch (port) {
        case "worktrees": next.worktrees = await attempt(w.label, errors, () => (w as Wired<"worktrees">).adapter.collect(w.ctx), []); break;
        case "codeHost": next.prs = await attempt(w.label, errors, () => (w as Wired<"codeHost">).adapter.collect(w.ctx), EMPTY.prs); break;
        case "tickets": {
          const t = w as Wired<"tickets">;
          next.tickets = await attempt(w.label, errors, () => t.adapter.collect(t.ctx), []);
          next.browseUrl = t.adapter.browseUrl;
          break;
        }
        case "sessions": {
          const s = w as Wired<"sessions">;
          next.sessions = await attempt(w.label, errors, async () => withApps(await s.adapter.collect(s.ctx), appsFor(cfg.sessions)), []);
          break;
        }
      }
    }
    next.errors[port] = errors;
  }));
  next.features = { ...prev.features, ...Object.fromEntries(await reads) };
  if (history && opts.waitForHistory !== false) await history;
  // Whatever read last finished, even one started by an earlier read: so it shows on the next read of anything.
  const found = historyReads.get(cfg.history);
  if (found) {
    next.history = found.latest ?? prev.history;
    next.errors.history = found.errors;
  }
  return next;
}

/** Turns raw port results into the snapshot every view reads. */
export function assemble(cfg: Config, inputs: Inputs, now = Date.now()): Snapshot {
  const sessions = linkSessions(inputs.sessions, readLedger());
  const { items, needs, myPrs: myPrStatuses } = buildSnapshot({
    worktrees: inputs.worktrees, myPrs: inputs.prs.myPrs, reviewRequests: inputs.prs.reviewRequests, tickets: inputs.tickets, sessions,
    keyPattern: new RegExp(cfg.keyPattern),
    now,
    staleAfterMs: cfg.staleAfterHours * 3_600_000,
    browseUrl: inputs.browseUrl,
    viewer: inputs.prs.viewer,
    requiredApprovals: (repo) => approvalsFor(cfg, repo),
  });
  return {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date(now).toISOString(),
    items, reviewRequests: inputs.prs.reviewRequests, needs, myPrs: myPrStatuses, sessions,
    features: featureViews(cfg, inputs, items, needs),
    errors: [...ALL_PORTS, "history" as const].flatMap((p) => inputs.errors[p] ?? []),
  };
}

const NOT_READ = "Not read yet";

/** Every configured feature laid out, in config order: one not read yet, or whose read failed, is empty and says why. */
function featureViews(cfg: Config, inputs: Inputs, items: Snapshot["items"], needs: Snapshot["needs"]) {
  const stations = new Map(cfg.features.map((f) => [f.name, f.stations]));
  const graphs = cfg.features.map((f) => inputs.features[f.name]?.graph ?? { name: f.name, tickets: [], links: [] });
  const defaultBranches = items.flatMap((i) => i.prs.flatMap((p) => (p.defaultBranch ? [p.defaultBranch] : [])));
  const pastSessionsOf = pastSessionMatcher(inputs.history, { keyPattern: new RegExp(cfg.keyPattern), defaultBranches: ["main", "master", ...defaultBranches] });
  return buildFeatures(graphs, items, needs, (name) => stations.get(name), pastSessionsOf).map((view) => {
    const read = inputs.features[view.name];
    const why = !read ? NOT_READ : read.error;
    return why ? { ...view, warnings: [why, ...view.warnings] } : view;
  });
}

/** The CLI's read: every port, and by default no feature, since `next` and `board` don't show them. */
export async function collect(cfg: Config, scope: ReadScope = PORTS_ONLY): Promise<Snapshot> {
  return assemble(cfg, await collectInputs(cfg, scope));
}

/** Whether a cached snapshot has read every feature the scope asks for, so it can stand in for a fresh read. */
function hasFeatures(cached: Snapshot, cfg: Config, scope: ReadScope): boolean {
  const read = new Set(cached.features.filter((f) => f.warnings[0] !== NOT_READ).map((f) => f.name));
  return featuresIn(scope, cfg.features.map((f) => f.name)).every((name) => read.has(name));
}

export async function snapshot(cfg: Config, refresh: boolean, scope: ReadScope = PORTS_ONLY): Promise<Snapshot> {
  if (!refresh && existsSync(CACHE_PATH)) {
    const age = Date.now() - statSync(CACHE_PATH).mtimeMs;
    if (age < cfg.cacheTtlSeconds * 1000) {
      const cached = JSON.parse(readFileSync(CACHE_PATH, "utf-8")) as Snapshot;
      if (cached.schemaVersion === SCHEMA_VERSION && hasFeatures(cached, cfg, scope)) return cached;
    }
  }
  const snap = await collect(cfg, scope);
  mkdirSync(dirname(CACHE_PATH), { recursive: true });
  writeFileSync(CACHE_PATH, JSON.stringify(snap, null, 2));
  return snap;
}

export function cachedSnapshot(): Snapshot | null {
  return existsSync(CACHE_PATH) ? (JSON.parse(readFileSync(CACHE_PATH, "utf-8")) as Snapshot) : null;
}
