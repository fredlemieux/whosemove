import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const SESSIONS_DIR = process.env.WORK_SESSIONS_DIR ?? join(homedir(), ".cache/work/sessions");

/** "paused" = its turn ended on a usage or rate limit: it carries on once the limit resets, so it isn't your move. */
export type AgentState = "working" | "asking" | "blocked" | "paused" | "finished";

export interface SessionState {
  sessionId: string;
  state: AgentState;
  question?: string;
  /** While paused: when the limit resets (ISO), when it could be told. */
  resetsAt?: string;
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

const RATE_LIMIT = "rate_limit";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "resets 10pm (Europe/Madrid)", "resets at 3:30am", "resets Jan 2, 9pm (UTC)". */
const RESETS = /\bresets\s+(?:at\s+)?(?:([a-z]{3})[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i;
const DAY_MS = 86_400_000;

/** A clock's reading in `zone` at `t`, as if that reading were UTC: the difference from `t` is the zone's offset. */
function wallClock(t: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  }).formatToParts(t);
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
}

function knownZone(zone: string | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false; // not a zone name, e.g. "local time"
  }
}

/**
 * When a limit's message says it resets ("resets 10pm (Europe/Madrid)"): the first such time after `now`, in the zone
 * it names, or this computer's when it names none. Undefined when no time can be read.
 */
export function resetTime(text: string | undefined, now = Date.now()): Date | undefined {
  const m = text?.match(RESETS);
  if (!m) return undefined;
  const [, month, day, hour12, minute = "0", half, named] = m;
  if (Number(hour12) < 1 || Number(hour12) > 12 || Number(minute) > 59) return undefined;
  const hour = (Number(hour12) % 12) + (half!.toLowerCase() === "pm" ? 12 : 0);
  const zone = knownZone(named) ? named : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = new Date(wallClock(now, zone));
  const monthAt = month ? MONTHS.indexOf(month.toLowerCase()) : today.getUTCMonth();
  if (monthAt < 0) return undefined;
  // The reading in the zone, then back to a real time by the zone's offset then.
  const at = (dayShift: number, yearShift = 0) => {
    const wall = Date.UTC(today.getUTCFullYear() + yearShift, monthAt, (month ? Number(day) : today.getUTCDate()) + dayShift, hour, Number(minute));
    return wall - (wallClock(wall, zone) - wall);
  };
  const first = at(0);
  if (first > now) return new Date(first);
  return new Date(month ? at(0, 1) : at(1));
}

/** A turn that ended on a usage or rate limit: paused, until the reset the transcript or the limit's message gives. */
function pausedOn(message: string | undefined, apiError: ApiError | undefined, now: number): Pick<SessionState, "state" | "resetsAt"> {
  const resets = apiError?.resetsAt ? new Date(apiError.resetsAt * 1000) : resetTime(message, now) ?? resetTime(apiError?.text, now);
  return resets ? { state: "paused", resetsAt: resets.toISOString() } : { state: "paused" };
}

/**
 * The state as it stands at `now`: a pause whose limit has reset, with nothing carrying the agent on, is a turn that
 * has ended, so your prompt is next.
 */
export function stateAt(s: Pick<SessionState, "state" | "resetsAt">, now = Date.now()): AgentState {
  return s.state === "paused" && s.resetsAt && Date.parse(s.resetsAt) <= now ? "finished" : s.state;
}

/**
 * Whether the hook should look in the transcript for the API error a turn ended on: always after StopFailure, and
 * after a Stop whose message speaks of a limit, so an ordinary turn's end reads nothing more.
 */
export function mayEndOnLimit(input: HookInput, lastMessage: string | undefined): boolean {
  return input.hook_event_name === "StopFailure" || (input.hook_event_name === "Stop" && /limit/i.test(lastMessage ?? ""));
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
  now = Date.now(),
): Pick<SessionState, "state" | "question" | "resetsAt"> | null {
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
      // Any other API error ends the turn with nothing to carry it on: your prompt is next, as after Stop.
      return (input.error ?? apiError?.error) === RATE_LIMIT ? pausedOn(input.last_assistant_message, apiError, now) : { state: "finished" };
    case "Stop":
      if (apiError?.error === RATE_LIMIT) return pausedOn(lastMessage, apiError, now);
      return lastMessage && endsWithQuestion(lastMessage)
        ? { state: "asking", question: questionSummary(lastMessage) }
        : { state: "finished" };
    default:
      return null;
  }
}

/** The parts of a transcript entry read here. */
interface TranscriptEntry {
  type?: string;
  message?: { content?: { type?: string; text?: string }[] };
  /** Set on an entry Claude Code wrote in place of a reply when a request failed. */
  isApiErrorMessage?: boolean;
  error?: unknown;
  apiErrorParams?: { rate_limit_info?: { resetsAt?: unknown } };
}

/** The last `bytes` of a file. */
function tailOf(path: string, bytes: number): string {
  const size = statSync(path).size;
  const length = Math.min(size, bytes);
  const buf = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf-8");
}

/** The transcript's assistant entries, last first, reading only the file's tail. */
function* assistantEntries(transcriptPath: string, tailBytes: number): Generator<TranscriptEntry> {
  if (!existsSync(transcriptPath)) return;
  for (const line of tailOf(transcriptPath, tailBytes).split("\n").reverse()) {
    if (!line.includes('"assistant"')) continue;
    try {
      const entry = JSON.parse(line) as TranscriptEntry;
      if (entry.type === "assistant") yield entry;
    } catch {
      // partial first line of the tail window
    }
  }
}

const textOf = (entry: TranscriptEntry): string => (entry.message?.content ?? [])
  .filter((c) => c.type === "text")
  .map((c) => c.text)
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
