import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { approvalsFor, CACHE_PATH, type Config } from "./config";
import { adapterEnv } from "./adapters/env";
import { buildAdapter } from "./adapters/registry";
import type { AdapterContext, AdapterOptions, PortName, Ports } from "./adapters/types";
import { buildSnapshot } from "./engine";
import { linkSessions, readLedger } from "./launch/ledger";
import { SCHEMA_VERSION, type Snapshot } from "./types";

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

export async function collect(cfg: Config): Promise<Snapshot> {
  const errors: string[] = [];
  const now = Date.now();
  const wt = tryWire("worktrees", cfg, now, errors);
  const host = tryWire("codeHost", cfg, now, errors);
  const tk = tryWire("tickets", cfg, now, errors);
  const ss = tryWire("sessions", cfg, now, errors);
  const noPrs: { myPrs: never[]; reviewRequests: never[]; viewer?: string } = { myPrs: [], reviewRequests: [] };
  const [worktrees, prs, tickets, rawSessions] = await Promise.all([
    wt ? attempt(wt.label, errors, () => wt.adapter.collect(wt.ctx), []) : [],
    host ? attempt(host.label, errors, () => host.adapter.collect(host.ctx), noPrs) : noPrs,
    tk ? attempt(tk.label, errors, () => tk.adapter.collect(tk.ctx), []) : [],
    ss ? attempt(ss.label, errors, () => ss.adapter.collect(ss.ctx), []) : [],
  ]);
  const sessions = linkSessions(rawSessions, readLedger());
  const { items, needs, myPrs: myPrStatuses } = buildSnapshot({
    worktrees, myPrs: prs.myPrs, reviewRequests: prs.reviewRequests, tickets, sessions,
    keyPattern: new RegExp(cfg.keyPattern),
    now,
    staleAfterMs: cfg.staleAfterHours * 3_600_000,
    browseUrl: tk?.adapter.browseUrl,
    viewer: prs.viewer,
    requiredApprovals: (repo) => approvalsFor(cfg, repo),
  });
  return {
    schemaVersion: SCHEMA_VERSION, generatedAt: new Date().toISOString(),
    items, reviewRequests: prs.reviewRequests, needs, myPrs: myPrStatuses, sessions, errors,
  };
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
