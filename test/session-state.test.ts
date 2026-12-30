import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ApiError, endsWithQuestion, type HookInput, lastApiError, lastAssistantText, mayEndOnLimit, nextState, readStates,
  removeState, resetTime, type SessionState, stateAt, transcriptProject, writeState,
} from "../src/session-state";

const input = (over: Partial<HookInput>): HookInput => ({ hook_event_name: "Stop", session_id: "s1", cwd: "/wt", ...over });

describe("endsWithQuestion", () => {
  describe("when the reply ends with numbered options before the voice line", () => {
    test("is asking", () => {
      expect(endsWithQuestion("Which next?\n1. Build it\n2. Hold off\n\n🗣️ Greg: Two options ready.")).toBe(true);
    });
  });

  describe("when the voice line itself asks", () => {
    test("is asking", () => {
      expect(endsWithQuestion("Done the thing.\n\n🗣️ Greg: Shall I build it?")).toBe(true);
    });
  });

  describe("when the reply ends with a plain question", () => {
    test("is asking", () => {
      expect(endsWithQuestion("I need the repo name. Which one?")).toBe(true);
    });
  });

  describe("when the reply reports finished work", () => {
    test("is not asking", () => {
      expect(endsWithQuestion("All tests pass.\n\n🗣️ Greg: Fixed and committed.")).toBe(false);
    });
  });

  describe("when a numbered list sits mid-reply and a statement ends it", () => {
    test("is not asking", () => {
      expect(endsWithQuestion("Steps:\n1. a\n2. b\nAll done.")).toBe(false);
    });
  });
});

describe("nextState", () => {
  describe("on UserPromptSubmit", () => {
    test("is working", () => {
      expect(nextState(input({ hook_event_name: "UserPromptSubmit" }), undefined)?.state).toBe("working");
    });
  });

  describe("on PreToolUse for AskUserQuestion", () => {
    test("is asking with the question text", () => {
      const s = nextState(input({
        hook_event_name: "PreToolUse", tool_name: "AskUserQuestion",
        tool_input: { questions: [{ question: "Which repo?" }] },
      }), undefined);
      expect(s).toEqual({ state: "asking", question: "Which repo?" });
    });
  });

  describe("on PreToolUse for another tool", () => {
    test("does not change state", () => {
      expect(nextState(input({ hook_event_name: "PreToolUse", tool_name: "Bash" }), undefined)).toBeNull();
    });
  });

  describe("on PostToolUse for AskUserQuestion", () => {
    test("is working", () => {
      expect(nextState(input({ hook_event_name: "PostToolUse", tool_name: "AskUserQuestion" }), undefined)?.state).toBe("working");
    });
  });

  describe("on a permission prompt notification", () => {
    test("is blocked", () => {
      expect(nextState(input({ hook_event_name: "Notification", notification_type: "permission_prompt" }), undefined)?.state).toBe("blocked");
    });
  });

  describe("on an idle notification", () => {
    test("does not change state", () => {
      expect(nextState(input({ hook_event_name: "Notification", notification_type: "idle_prompt" }), undefined)).toBeNull();
    });
  });

  describe("on Stop after a question", () => {
    test("is asking", () => {
      expect(nextState(input({}), "Which one?")?.state).toBe("asking");
    });
  });

  describe("on Stop after a statement", () => {
    test("is finished", () => {
      expect(nextState(input({}), "Done.")?.state).toBe("finished");
    });
  });
});

describe("transcriptProject", () => {
  let path: string | undefined;

  describe("with a transcript path", () => {
    beforeEach(() => {
      path = "/Users/me/.claude/projects/-Users-me-app/abc-1.jsonl";
    });

    test("is the name of the folder the transcript is in", () => {
      expect(transcriptProject(path)).toBe("-Users-me-app");
    });
  });

  describe("without a transcript path", () => {
    beforeEach(() => {
      path = undefined;
    });

    test("is undefined", () => {
      expect(transcriptProject(path)).toBeUndefined();
    });
  });
});

describe("lastAssistantText", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-transcript-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("returns the text of the final assistant entry", () => {
    const file = join(dir, "t.jsonl");
    const entries = [
      { type: "assistant", message: { content: [{ type: "text", text: "first" }] } },
      { type: "user", message: { content: "reply" } },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }, { type: "text", text: "second" }] } },
    ];
    writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n"));
    expect(lastAssistantText(file)).toBe("second");
  });
});

describe("state files", () => {
  let dir: string;
  const NOW = Date.parse("2026-11-30T12:00:00Z");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-sessions-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("reads back a written state", () => {
    writeState({ sessionId: "a", state: "asking", cwd: "/wt", updatedAt: "2026-11-30T11:00:00Z" }, dir);
    expect(readStates(dir, NOW)[0]?.state).toBe("asking");
  });

  test("ignores states older than the max age", () => {
    writeState({ sessionId: "a", state: "asking", cwd: "/wt", updatedAt: "2026-11-01T11:00:00Z" }, dir);
    expect(readStates(dir, NOW)).toHaveLength(0);
  });

  test("removes a state on session end", () => {
    writeState({ sessionId: "a", state: "asking", cwd: "/wt", updatedAt: "2026-11-30T11:00:00Z" }, dir);
    removeState("a", dir);
    expect(readStates(dir, NOW)).toHaveLength(0);
  });
});

describe("nextState for a permission notification", () => {
  const notification = { hook_event_name: "Notification", session_id: "s", notification_type: "permission_prompt", message: "Claude needs your permission" };

  describe("while the agent is asking a question", () => {
    test("keeps it asking", () => {
      expect(nextState(notification, undefined, { state: "asking" })).toBeNull();
    });
  });

  describe("while the agent is working", () => {
    test("marks it blocked", () => {
      expect(nextState(notification, undefined, { state: "working" })?.state).toBe("blocked");
    });
  });
});

describe("nextState after a tool finishes", () => {
  const finished = (tool: string) => ({ hook_event_name: "PostToolUse", session_id: "s", tool_name: tool });

  describe("when the agent was blocked on permission", () => {
    test("marks it working again", () => {
      expect(nextState(finished("Bash"), undefined, { state: "blocked" })?.state).toBe("working");
    });
  });

  describe("when the agent was already working", () => {
    test("writes nothing", () => {
      expect(nextState(finished("Bash"), undefined, { state: "working" })).toBeNull();
    });
  });

  describe("when the question menu closes", () => {
    test("marks it working", () => {
      expect(nextState(finished("AskUserQuestion"), undefined, { state: "asking" })?.state).toBe("working");
    });
  });
});

// Made-up limit messages in the shape Claude Code writes them, read at a fixed moment.
const WEEKLY = "You've hit your weekly limit · resets 10pm (UTC)";
const SESSION = "You've hit your session limit · resets 3:30am (Asia/Tokyo)";
const AT = Date.parse("2026-12-30T12:00:00Z");
const iso = (s: string) => new Date(s).toISOString();

describe("A usage limit, from the hook", () => {
  let failure: HookInput;
  const working = { state: "working" as const };

  beforeEach(() => {
    failure = input({ hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: WEEKLY });
  });

  describe("when the turn fails on a rate limit", () => {
    test("pauses the agent", () => {
      expect(nextState(failure, undefined, working, undefined, AT)?.state).toBe("paused");
    });

    test("says when the limit resets", () => {
      expect(nextState(failure, undefined, working, undefined, AT)?.resetsAt).toBe(iso("2026-12-30T22:00:00Z"));
    });
  });

  describe("when its message gives no reset time", () => {
    beforeEach(() => {
      failure.last_assistant_message = "API Error: Rate limit reached";
    });

    test("pauses the agent with no reset time", () => {
      expect(nextState(failure, undefined, working, undefined, AT)).toEqual({ state: "paused" });
    });

    test("takes the reset time from the transcript's error text instead", () => {
      const apiError: ApiError = { error: "rate_limit", text: SESSION };
      expect(nextState(failure, undefined, working, apiError, AT)?.resetsAt).toBe(iso("2026-12-30T18:30:00Z"));
    });
  });

  describe("when the transcript's error has the exact reset time", () => {
    test("prefers it to the message's", () => {
      const apiError: ApiError = { error: "rate_limit", text: WEEKLY, resetsAt: Date.parse("2026-12-30T21:45:00Z") / 1000 };
      expect(nextState(failure, undefined, working, apiError, AT)?.resetsAt).toBe(iso("2026-12-30T21:45:00Z"));
    });
  });

  describe("when the turn fails on an ordinary error", () => {
    test("finishes the agent, for a server error", () => {
      expect(nextState({ ...failure, error: "server_error", last_assistant_message: "API Error: 500" }, undefined, working)).toEqual({ state: "finished" });
    });

    test("finishes the agent, for a failed sign-in", () => {
      expect(nextState({ ...failure, error: "authentication_failed", last_assistant_message: "Please run /login" }, undefined, working)).toEqual({ state: "finished" });
    });
  });
});

describe("A usage limit, from the transcript's tail", () => {
  let limit: ApiError;
  const working = { state: "working" as const };

  beforeEach(() => {
    limit = { error: "rate_limit", text: WEEKLY };
  });

  describe("when a Stop follows a turn that ended on a limit", () => {
    test("pauses the agent rather than finishing it", () => {
      expect(nextState(input({ hook_event_name: "Stop" }), WEEKLY, working, limit, AT)?.state).toBe("paused");
    });

    test("says when the limit resets", () => {
      expect(nextState(input({ hook_event_name: "Stop" }), WEEKLY, working, limit, AT)?.resetsAt).toBe(iso("2026-12-30T22:00:00Z"));
    });
  });

  describe("when a StopFailure doesn't name its error", () => {
    test("pauses the agent on the transcript's rate limit", () => {
      expect(nextState(input({ hook_event_name: "StopFailure" }), undefined, working, limit, AT)?.state).toBe("paused");
    });
  });

  describe("when the transcript ends on an ordinary error", () => {
    test("finishes the agent on Stop", () => {
      expect(nextState(input({ hook_event_name: "Stop" }), "API Error: 500", working, { error: "server_error", text: "API Error: 500" })?.state).toBe("finished");
    });
  });

  describe("when a reply only talks about a limit", () => {
    test("finishes the agent on Stop", () => {
      expect(nextState(input({ hook_event_name: "Stop" }), `Logged the bug: "${WEEKLY}" showed as at work.`, working)?.state).toBe("finished");
    });
  });
});

describe("Looking in the transcript for a limit", () => {
  describe("after a StopFailure", () => {
    test("looks", () => {
      expect(mayEndOnLimit(input({ hook_event_name: "StopFailure" }), undefined)).toBe(true);
    });
  });

  describe("after a Stop whose message speaks of a limit", () => {
    test("looks", () => {
      expect(mayEndOnLimit(input({ hook_event_name: "Stop" }), WEEKLY)).toBe(true);
    });
  });

  describe("after an ordinary Stop", () => {
    test("doesn't look", () => {
      expect(mayEndOnLimit(input({ hook_event_name: "Stop" }), "All tests pass.")).toBe(false);
    });
  });
});

describe("lastApiError", () => {
  let dir: string;
  let file: string;
  const reply = { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } };
  const limitEntry = {
    type: "assistant", isApiErrorMessage: true, error: "rate_limit",
    apiErrorParams: { rate_limit_info: { rateLimitType: "seven_day", resetsAt: 1_798_668_000 } },
    message: { model: "<synthetic>", content: [{ type: "text", text: WEEKLY }] },
  };
  const write = (...entries: object[]) => writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n"));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-transcript-"));
    file = join(dir, "t.jsonl");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("when the transcript ends on a rate limit", () => {
    beforeEach(() => write(reply, { type: "user", message: { content: "go on" } }, limitEntry));

    test("reads its kind and text", () => {
      expect(lastApiError(file)).toMatchObject({ error: "rate_limit", text: WEEKLY });
    });

    test("reads when it resets", () => {
      expect(lastApiError(file)?.resetsAt).toBe(1_798_668_000);
    });
  });

  describe("when the error is beyond the tail it reads", () => {
    beforeEach(() => write(limitEntry, { type: "user", message: { content: "x".repeat(2_000) } }));

    test("finds none", () => {
      expect(lastApiError(file, 1_000)).toBeUndefined();
    });
  });

  describe("when a reply came after the error", () => {
    beforeEach(() => write(limitEntry, { type: "user", message: { content: "go on" } }, reply));

    test("finds none", () => {
      expect(lastApiError(file)).toBeUndefined();
    });
  });

  describe("when a retry was logged but the turn went on", () => {
    beforeEach(() => write(reply, { type: "system", subtype: "api_error", level: "error", retryAttempt: 1 }));

    test("finds none", () => {
      expect(lastApiError(file)).toBeUndefined();
    });
  });
});

describe("resetTime", () => {
  describe("with an hour later today in the zone it names", () => {
    test("is today at that hour", () => {
      expect(resetTime(WEEKLY, AT)?.toISOString()).toBe(iso("2026-12-30T22:00:00Z"));
    });
  });

  describe("with hours and minutes in a zone ahead of UTC", () => {
    test("is that time in that zone", () => {
      expect(resetTime(SESSION, AT)?.toISOString()).toBe(iso("2026-12-30T18:30:00Z"));
    });
  });

  describe("with \"at\" before the time", () => {
    test("reads the time", () => {
      expect(resetTime("Limit reached · resets at 10pm (UTC)", AT)?.toISOString()).toBe(iso("2026-12-30T22:00:00Z"));
    });
  });

  describe("with an hour already gone today", () => {
    test("is tomorrow at that hour", () => {
      expect(resetTime("You've hit your session limit · resets 9am (UTC)", AT)?.toISOString()).toBe(iso("2026-12-31T09:00:00Z"));
    });
  });

  describe("at midnight", () => {
    test("reads 12am as the coming midnight", () => {
      expect(resetTime("You've hit your session limit · resets 12am (UTC)", AT)?.toISOString()).toBe(iso("2026-12-31T00:00:00Z"));
    });
  });

  describe("with a date already gone this year", () => {
    test("is that date next year", () => {
      expect(resetTime("You've hit your weekly limit · resets Jan 2, 9pm (UTC)", AT)?.toISOString()).toBe(iso("2027-01-02T21:00:00Z"));
    });
  });

  describe("with no zone it knows", () => {
    test("reads the time on this computer's clock", () => {
      const local = new Date(AT);
      local.setHours(22, 0, 0, 0);
      if (local.getTime() <= AT) local.setDate(local.getDate() + 1);
      expect(resetTime("You've hit your weekly limit · resets 10pm (local time)", AT)?.toISOString()).toBe(local.toISOString());
    });
  });

  describe("with no time it can read", () => {
    test("gives none", () => {
      expect(resetTime("You've hit your weekly limit · resets soon", AT)).toBeUndefined();
    });
  });

  describe("with an hour no clock has", () => {
    test("gives none", () => {
      expect(resetTime("resets 13pm", AT)).toBeUndefined();
    });
  });
});

describe("stateAt", () => {
  let paused: Pick<SessionState, "state" | "resetsAt">;

  beforeEach(() => {
    paused = { state: "paused", resetsAt: iso("2026-12-30T22:00:00Z") };
  });

  describe("before the limit resets", () => {
    test("is paused", () => {
      expect(stateAt(paused, AT)).toBe("paused");
    });
  });

  describe("once the limit has reset with nothing carrying it on", () => {
    test("has finished", () => {
      expect(stateAt(paused, Date.parse("2026-12-30T22:01:00Z"))).toBe("finished");
    });
  });

  describe("with no reset time", () => {
    test("stays paused", () => {
      expect(stateAt({ state: "paused" }, Date.parse("2027-01-30T00:00:00Z"))).toBe("paused");
    });
  });

  describe("for any other state", () => {
    test("is that state", () => {
      expect(stateAt({ state: "working" }, AT)).toBe("working");
    });
  });
});

describe("A paused agent, once it resumes", () => {
  let paused: Pick<SessionState, "state">;

  beforeEach(() => {
    paused = { state: "paused" };
  });

  describe("when a new prompt arrives", () => {
    test("is working", () => {
      expect(nextState(input({ hook_event_name: "UserPromptSubmit" }), undefined, paused)?.state).toBe("working");
    });

    test("drops the reset time", () => {
      expect(nextState(input({ hook_event_name: "UserPromptSubmit" }), undefined, paused)).toEqual({ state: "working" });
    });
  });

  describe("when a tool finishes", () => {
    test("is working", () => {
      expect(nextState(input({ hook_event_name: "PostToolUse", tool_name: "Bash" }), undefined, paused)?.state).toBe("working");
    });
  });

  describe("when Claude Code carries on by itself at the reset", () => {
    test("is working", () => {
      expect(nextState(input({ hook_event_name: "Notification", notification_type: "quota_auto_resume_fired" }), undefined, paused)?.state).toBe("working");
    });
  });

  describe("when an idle notification arrives", () => {
    test("stays paused", () => {
      expect(nextState(input({ hook_event_name: "Notification", notification_type: "idle_prompt" }), undefined, paused)).toBeNull();
    });
  });
});
