#!/usr/bin/env bun
/**
 * Claude Code hook: records each session's state for `work next`.
 * Register for UserPromptSubmit, PreToolUse (AskUserQuestion), PostToolUse (all tools,
 * async), Notification, Stop, StopFailure and SessionEnd. Never blocks: always exits 0, prints nothing.
 */
import { spawnSync } from "node:child_process";
import {
  type HookInput, lastApiError, lastAssistantText, mayEndOnLimit, nextState, readStates, removeState, transcriptProject, writeState,
} from "../src/session-state";

function branchOf(cwd: string): string | undefined {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf-8", timeout: 1000 });
  const b = r.status === 0 ? r.stdout.trim() : "";
  return b && b !== "HEAD" ? b : undefined;
}

try {
  const input = JSON.parse(await Bun.stdin.text()) as HookInput;
  if (input.session_id) {
    if (input.hook_event_name === "SessionEnd") {
      removeState(input.session_id);
    } else {
      const last = input.hook_event_name === "Stop"
        ? input.last_assistant_message ?? (input.transcript_path ? lastAssistantText(input.transcript_path) : undefined)
        : undefined;
      const apiError = input.transcript_path && mayEndOnLimit(input, last) ? lastApiError(input.transcript_path) : undefined;
      const prev = readStates().find((s) => s.sessionId === input.session_id);
      const next = nextState(input, last, prev, apiError);
      if (next) {
        const cwd = input.cwd ?? process.cwd();
        writeState({
          sessionId: input.session_id,
          ...next,
          cwd,
          project: transcriptProject(input.transcript_path) ?? prev?.project,
          branch: prev?.cwd === cwd ? prev.branch : branchOf(cwd),
          workspaceId: process.env.CMUX_WORKSPACE_ID,
          surfaceId: process.env.CMUX_SURFACE_ID,
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }
} catch {
  // a state hook must never disturb the session
}
process.exit(0);
