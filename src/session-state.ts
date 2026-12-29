import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SESSIONS_DIR = process.env.WORK_SESSIONS_DIR ?? join(homedir(), ".cache/work/sessions");

/** "paused" = its turn ended on a usage or rate limit: it carries on once the limit resets, so it isn't your move. */
export type AgentState = "working" | "asking" | "blocked" | "paused" | "finished";

export interface SessionState {
  sessionId: string;
  state: AgentState;
  question?: string;
  /** While paused: when the limit resets, as the clock reads it ("22:00"), when it could be told. */
  resets?: string;
  cwd: string;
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
  /** StopFailure: the kind of API error the turn ended on, e.g. "rate_limit". */
  error?: string;
}

/** An API error Claude Code wrote into the transcript in place of a reply: its kind, its text, and when a limit resets. */
export interface ApiError {
  error: string;
  text: string;
  /** Unix seconds, from the record's rate-limit details. */
  resetsAt?: number;
}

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

const RATE_LIMIT = "rate_limit";
const RESETS = /\bresets\s+(?:[a-z]{3,9}\s+\d{1,2},?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;
const pad = (n: number) => String(n).padStart(2, "0");

/** The reset time in a limit's message ("resets 10pm (Europe/Madrid)") on a 24-hour clock ("22:00"). */
export function resetClock(text: string | undefined): string | undefined {
  const m = text?.match(RESETS);
  if (!m) return undefined;
  const hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return undefined;
  return `${pad((hour % 12) + (m[3]!.toLowerCase() === "pm" ? 12 : 0))}:${pad(minute)}`;
}

/** Unix seconds on a 24-hour clock ("22:00"), in `timeZone` (this computer's by default). */
export function clockAt(seconds: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(seconds * 1000);
}

/** A turn that ended on a usage or rate limit: paused, with when it resets if the hook's message or the transcript says. */
function pausedOn(message: string | undefined, apiError: ApiError | undefined): Pick<SessionState, "state" | "resets"> {
  const resets = resetClock(message) ?? resetClock(apiError?.text) ?? (apiError?.resetsAt ? clockAt(apiError.resetsAt) : undefined);
  return resets ? { state: "paused", resets } : { state: "paused" };
}

/**
 * Whether the hook should look in the transcript for the API error a turn ended on: always after StopFailure, and
 * after a Stop whose message speaks of a limit, so an ordinary turn's end reads nothing more.
 */
export function mayEndOnLimit(input: HookInput, lastMessage: string | undefined): boolean {
  return input.hook_event_name === "StopFailure" || (input.hook_event_name === "Stop" && /\blimit\b/i.test(lastMessage ?? ""));
}

/**
 * Maps a hook event to the session's new state. null = event doesn't change state.
 * `apiError` is the transcript's last record when Claude Code wrote an API error there: the fallback for a limit the
 * hook event doesn't name (an older Claude Code ran Stop, not StopFailure, when a turn hit one).
 */
export function nextState(
  input: HookInput,
  lastMessage: string | undefined,
  prev?: Pick<SessionState, "state">,
  apiError?: ApiError,
): Pick<SessionState, "state" | "question" | "resets"> | null {
  switch (input.hook_event_name) {
    case "UserPromptSubmit":
      return { state: "working" };
    case "PreToolUse":
      if (input.tool_name !== "AskUserQuestion") return null;
      return { state: "asking", question: input.tool_input?.questions?.[0]?.question?.slice(0, 120) };
    case "PostToolUse":
      // A finished tool means the agent is moving again: the question was answered, the permission it was blocked on
      // was granted, or the limit it was paused on reset.
      if (input.tool_name === "AskUserQuestion") return { state: "working" };
      return prev?.state === "blocked" || prev?.state === "paused" ? { state: "working" } : null;
    case "Notification":
      // Claude Code carrying on by itself once a usage limit resets.
      if (input.notification_type === "quota_auto_resume_fired") return { state: "working" };
      // A question menu also raises a permission-style notification: it is still a question.
      if (prev?.state === "asking") return null;
      return input.notification_type === "permission_prompt"
        ? { state: "blocked", question: input.message?.slice(0, 120) }
        : null;
    case "StopFailure":
      // Any other API error ends the turn too, but nothing resets it: it is left as it was.
      return (input.error ?? apiError?.error) === RATE_LIMIT ? pausedOn(input.last_assistant_message, apiError) : null;
    case "Stop":
      if (apiError?.error === RATE_LIMIT) return pausedOn(lastMessage, apiError);
      return lastMessage && endsWithQuestion(lastMessage)
        ? { state: "asking", question: questionSummary(lastMessage) }
        : { state: "finished" };
    default:
      return null;
  }
}

/** The transcript's assistant entries, last first, reading only the file's tail. */
function* assistantEntries(transcriptPath: string, tailBytes: number): Generator<any> {
  if (!existsSync(transcriptPath)) return;
  const size = statSync(transcriptPath).size;
  const buf = readFileSync(transcriptPath);
  const lines = buf.subarray(Math.max(0, size - tailBytes)).toString("utf-8").split("\n").reverse();
  for (const line of lines) {
    if (!line.includes('"assistant"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === "assistant") yield entry;
    } catch {
      // partial first line of the tail window
    }
  }
}

const textOf = (entry: any): string => (entry.message?.content ?? [])
  .filter((c: any) => c.type === "text")
  .map((c: any) => c.text)
  .join("\n");

/** Last assistant text from a Claude Code JSONL transcript, reading only the file's tail. */
export function lastAssistantText(transcriptPath: string, tailBytes = 256_000): string | undefined {
  for (const entry of assistantEntries(transcriptPath, tailBytes)) {
    const text = textOf(entry);
    if (text.trim()) return text;
  }
  return undefined;
}

/** The API error the transcript ends on, if its last assistant entry is one Claude Code wrote in place of a reply. */
export function lastApiError(transcriptPath: string, tailBytes = 256_000): ApiError | undefined {
  const { value: entry } = assistantEntries(transcriptPath, tailBytes).next();
  if (!entry?.isApiErrorMessage || typeof entry.error !== "string") return undefined;
  const resetsAt = entry.apiErrorParams?.rate_limit_info?.resetsAt;
  return { error: entry.error, text: textOf(entry), ...(typeof resetsAt === "number" && { resetsAt }) };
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
