import { claudeHookAdapter } from "./claude-hook";
import { cmuxAdapter } from "./cmux";
import { commandCodeHost, commandFeature, commandSessions, commandTickets, commandWorktrees } from "./command";
import { gitAdapter } from "./git";
import { githubAdapter } from "./github";
import { jiraAdapter, jiraFeature } from "./jira";
import type { AdapterOptions, FeatureSource, Ports, PortName } from "./types";

type Factories = { [P in PortName]: Record<string, (opts: AdapterOptions) => Ports[P]> };

const none = { collect: async () => [] };

export const ADAPTERS: Factories = {
  worktrees: { git: gitAdapter, command: commandWorktrees },
  codeHost: {
    github: githubAdapter,
    command: commandCodeHost,
    none: () => ({ collect: async () => ({ myPrs: [], reviewRequests: [] }) }),
  },
  tickets: { jira: jiraAdapter, command: commandTickets, none: () => none },
  sessions: { cmux: cmuxAdapter, "claude-hook": claudeHookAdapter, command: commandSessions, none: () => none },
};

export function buildAdapter<P extends PortName>(port: P, opts: AdapterOptions): Ports[P] {
  const factory = ADAPTERS[port][opts.adapter];
  if (!factory) {
    throw new Error(`Unknown ${port} adapter "${opts.adapter}". Available: ${Object.keys(ADAPTERS[port]).join(", ")}`);
  }
  return factory(opts) as Ports[P];
}

export const FEATURE_ADAPTERS: Record<string, (opts: AdapterOptions) => FeatureSource> = { jira: jiraFeature, command: commandFeature };

export function buildFeatureSource(opts: AdapterOptions): FeatureSource {
  const factory = FEATURE_ADAPTERS[opts.adapter];
  if (!factory) {
    throw new Error(`Unknown features adapter "${opts.adapter}". Available: ${Object.keys(FEATURE_ADAPTERS).join(", ")}`);
  }
  return factory(opts);
}
