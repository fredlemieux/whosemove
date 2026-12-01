import { readStates } from "../session-state";
import { mergeSessions } from "./cmux";
import type { SessionSource } from "./types";

/**
 * `claude-hook` adapter: sessions from the Claude Code session-state hook alone, for
 * setups without cmux. `work go` prints the session's directory instead of focusing it.
 */
export const claudeHookAdapter = (): SessionSource => ({
  collect: async () => mergeSessions([], readStates()),
});
