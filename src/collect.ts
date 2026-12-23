import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { approvalsFor, CACHE_PATH, type Config } from "./config";
import { adapterEnv } from "./adapters/env";
import { appsFor, withApps } from "./adapters/apps";
import { buildAdapter, buildFeatureSource } from "./adapters/registry";
import type { AdapterContext, AdapterOptions, PortName, Ports } from "./adapters/types";
import { buildSnapshot } from "./engine";
import { buildFeatures } from "./features";
import { linkSessions, readLedger } from "./launch/ledger";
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
  features: FeatureGraph[];
  browseUrl?: string;
  /** Collection errors by source, so a partial refresh replaces only its own. */
  errors: Partial<Record<Source, string[]>>;
}

/** What one refresh can collect: a port, or every configured feature. */
export type Source = PortName | "features";

const ALL_SOURCES: Source[] = ["worktrees", "codeHost", "tickets", "sessions", "features"];
const EMPTY: Inputs = { worktrees: [], prs: { myPrs: [], reviewRequests: [] }, tickets: [], sessions: [], features: [], errors: {} };

/** Collects every feature. One that fails keeps what it last collected, so a flaky tracker doesn't blank its view. */
async function collectFeatures(cfg: Config, now: number, prev: FeatureGraph[], errors: string[]): Promise<FeatureGraph[]> {
  const graphs = await Promise.all(cfg.features.map(async (f) => {
    const label = `features (${f.name}: ${f.adapter})`;
    const last = prev.find((g) => g.name === f.name);
    try {
      return await buildFeatureSource(f).collect({ now, env: adapterEnv(f) });
    } catch (e) {
      errors.push(`${label}: ${(e as Error).message}`);
      return last;
    }
  }));
  return graphs.filter((g): g is FeatureGraph => !!g);
}

/** Collects the given sources (all by default), keeping `prev` for the rest. */
export async function collectInputs(cfg: Config, sources: Source[] = ALL_SOURCES, prev: Inputs = EMPTY): Promise<Inputs> {
  const now = Date.now();
  const next: Inputs = { ...prev, errors: { ...prev.errors } };
  await Promise.all(sources.map(async (source) => {
    const errors: string[] = [];
    if (source === "features") {
      next.features = await collectFeatures(cfg, now, prev.features, errors);
      next.errors.features = errors;
      return;
    }
    const w = tryWire(source, cfg, now, errors);
    if (w) {
      switch (source) {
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
    next.errors[source] = errors;
  }));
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
    features: buildFeatures(inputs.features, items, needs),
    errors: ALL_SOURCES.flatMap((p) => inputs.errors[p] ?? []),
  };
}

export async function collect(cfg: Config): Promise<Snapshot> {
  return assemble(cfg, await collectInputs(cfg));
}

export async function snapshot(cfg: Config, refresh: boolean): Promise<Snapshot> {
  if (!refresh && existsSync(CACHE_PATH)) {
    const age = Date.now() - statSync(CACHE_PATH).mtimeMs;
    if (age < cfg.cacheTtlSeconds * 1000) {
      const cached = JSON.parse(readFileSync(CACHE_PATH, "utf-8")) as Snapshot;
      if (cached.schemaVersion === SCHEMA_VERSION) return cached;
    }
  }
  const snap = await collect(cfg);
  mkdirSync(dirname(CACHE_PATH), { recursive: true });
  writeFileSync(CACHE_PATH, JSON.stringify(snap, null, 2));
  return snap;
}

export function cachedSnapshot(): Snapshot | null {
  return existsSync(CACHE_PATH) ? (JSON.parse(readFileSync(CACHE_PATH, "utf-8")) as Snapshot) : null;
}
