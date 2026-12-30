import { claudeHookAdapter } from "./claude-hook";
import { claudeTranscriptsAdapter } from "./claude-transcripts";
import { cmuxAdapter } from "./cmux";
import { commandCodeHost, commandSessions, commandTickets, commandWorktrees } from "./command";
import { gitAdapter } from "./git";
import { githubAdapter } from "./github";
import { jiraAdapter } from "./jira";
import { shortcutAdapter } from "./shortcut";
import type { AdapterOptions, Ports, PortName } from "./types";

type Factories = { [P in PortName]: Record<string, (opts: AdapterOptions) => Ports[P]> };

const none = { collect: async () => [] };

export const ADAPTERS: Factories = {
  worktrees: { git: gitAdapter, command: commandWorktrees },
  codeHost: {
    github: githubAdapter,
    command: commandCodeHost,
    none: () => ({ collect: async () => ({ myPrs: [], reviewRequests: [] }) }),
  },
  tickets: { jira: jiraAdapter, shortcut: shortcutAdapter, command: commandTickets, none: () => none },
  sessions: { cmux: cmuxAdapter, "claude-hook": claudeHookAdapter, command: commandSessions, none: () => none },
  history: { "claude-transcripts": claudeTranscriptsAdapter, none: () => none },
};

export function buildAdapter<P extends PortName>(port: P, opts: AdapterOptions): Ports[P] {
  const factory = ADAPTERS[port][opts.adapter];
  if (!factory) {
    throw new Error(`Unknown ${port} adapter "${opts.adapter}". Available: ${Object.keys(ADAPTERS[port]).join(", ")}`);
  }
  return factory(opts) as Ports[P];
}
