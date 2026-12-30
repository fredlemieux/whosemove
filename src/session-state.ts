import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const SESSIONS_DIR = process.env.WORK_SESSIONS_DIR ?? join(homedir(), ".cache/work/sessions");

export type AgentState = "working" | "asking" | "blocked" | "finished";

export interface SessionState {
  sessionId: string;
  state: AgentState;
  question?: string;
  cwd: string;
  /** Claude Code's folder for the session's transcript, named after where it started, which `cwd` can move away from. */
  project?: string;
  branch?: string;
  workspaceId?: string;
  surfaceId?: string;
  updatedAt: string;
}

export interface HookInput {
  hook_event_name: string;
  session_id: string;
  cwd?: string;
  transcript_path?: string;
  tool_name?: string;
  tool_input?: { questions?: { question?: string; header?: string }[] };
  last_assistant_message?: string;
  notification_type?: string;
  message?: string;
}

/** The folder in ~/.claude/projects a transcript is filed in, or undefined without a transcript path. */
export const transcriptProject = (transcriptPath?: string) => (transcriptPath ? basename(dirname(transcriptPath)) : undefined);

const VOICE_LINE = /^\s*🗣️/u;
const NUMBERED = /^\s*\d+\.\s+\S/;

/**
 * Does the agent's final message end by asking for a decision?
 * Asking = the last meaningful line ends in "?" or is a numbered option,
 * or the spoken summary line itself ends in "?".
 */
export function endsWithQuestion(text: string): boolean {
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
  const voice = lines.at(-1);
  if (voice && VOICE_LINE.test(voice)) {
    if (voice.endsWith("?")) return true;
    lines.pop();
  }
  const last = lines.at(-1);
  if (!last) return false;
  return last.endsWith("?") || NUMBERED.test(last);
}

/** Best one-line summary of what is being asked. */
export function questionSummary(text: string): string | undefined {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const asked = [...lines].reverse().find((l) => l.endsWith("?") && !VOICE_LINE.test(l));
  return asked?.replace(/^[#>*\-\s]+/, "").slice(0, 120);
}

/** Maps a hook event to the session's new state. null = event doesn't change state. */
export function nextState(
  input: HookInput,
  lastMessage: string | undefined,
  prev?: Pick<SessionState, "state">,
): Pick<SessionState, "state" | "question"> | null {
  switch (input.hook_event_name) {
    case "UserPromptSubmit":
      return { state: "working" };
    case "PreToolUse":
      if (input.tool_name !== "AskUserQuestion") return null;
      return { state: "asking", question: input.tool_input?.questions?.[0]?.question?.slice(0, 120) };
    case "PostToolUse":
      // A finished tool means the agent is moving again: the question was answered,
      // or the permission it was blocked on was granted.
      if (input.tool_name === "AskUserQuestion") return { state: "working" };
      return prev?.state === "blocked" ? { state: "working" } : null;
    case "Notification":
      // A question menu also raises a permission-style notification: it is still a question.
      if (prev?.state === "asking") return null;
      return input.notification_type === "permission_prompt"
        ? { state: "blocked", question: input.message?.slice(0, 120) }
        : null;
    case "Stop":
      return lastMessage && endsWithQuestion(lastMessage)
        ? { state: "asking", question: questionSummary(lastMessage) }
        : { state: "finished" };
    default:
      return null;
  }
}

/** Last assistant text from a Claude Code JSONL transcript, reading only the file's tail. */
export function lastAssistantText(transcriptPath: string, tailBytes = 256_000): string | undefined {
  if (!existsSync(transcriptPath)) return undefined;
  const size = statSync(transcriptPath).size;
  const buf = readFileSync(transcriptPath);
  const lines = buf.subarray(Math.max(0, size - tailBytes)).toString("utf-8").split("\n").reverse();
  for (const line of lines) {
    if (!line.includes('"assistant"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type !== "assistant") continue;
      const text = (entry.message?.content ?? [])
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("\n");
      if (text.trim()) return text;
    } catch {
      // partial first line of the tail window
    }
  }
  return undefined;
}

export function writeState(s: SessionState, dir = SESSIONS_DIR): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${s.sessionId}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(s));
  renameSync(`${file}.tmp`, file);
}

export function removeState(sessionId: string, dir = SESSIONS_DIR): void {
  rmSync(join(dir, `${sessionId}.json`), { force: true });
}

export function readStates(dir = SESSIONS_DIR, now = Date.now(), maxAgeMs = 7 * 86_400_000): SessionState[] {
  if (!existsSync(dir)) return [];
  const out: SessionState[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = JSON.parse(readFileSync(join(dir, f), "utf-8")) as SessionState;
      if (now - Date.parse(s.updatedAt) < maxAgeMs) out.push(s);
    } catch {
      // ignore a file mid-write or corrupt
    }
  }
  return out;
}
