import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  endsWithQuestion, type HookInput, lastAssistantText, nextState, readStates, removeState, transcriptProject, writeState,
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
