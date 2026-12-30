import { beforeEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionSource } from "../src/adapters/types";
import { collectInputs } from "../src/collect";
import { buildFeature } from "../src/features";
import { parseConfig } from "../src/config";
import { cleanText, groupAgents, handle, isShellShortcut, loadStatic, type ServeDeps, stateSocket, tokenOk, type Viewer } from "../src/serve/app";
import { certNote, loadOrCreateToken, pairingLines, sameSnapshot, svgQr, tailscaleName, terminalQr } from "../src/serve/server";
import { focusView } from "../src/focus";
import type { Session, Snapshot } from "../src/types";
import { focusSnapshot, RULES } from "./fixtures/focus";

const ROOT = join(import.meta.dir, "..");
const TOKEN = "t0ken-for-tests";

const session = (over: Partial<Session>): Session => ({
  workspaceRef: "WS-1", surfaceId: "SF-1", title: "Fix CI", cwd: "/w", waiting: true, source: "hook", ...over,
});

const snap = (sessions: Session[]): Snapshot => ({
  schemaVersion: 4, generatedAt: "2026-12-01T00:00:00Z", items: [], reviewRequests: [], needs: [], myPrs: [], sessions, features: [], errors: [],
});

let calls: unknown[][];
let deps: ServeDeps;

beforeEach(() => {
  calls = [];
  const adapter: SessionSource = {
    collect: async () => [],
    read: async (...a) => (calls.push(["read", ...a]), "screen text"),
    send: async (...a) => void calls.push(["send", ...a]),
    focus: async (...a) => void calls.push(["focus", ...a]),
  };
  deps = {
    token: TOKEN,
    snapshot: () => snap([session({})]),
    playbookKinds: ["review", "ci"],
    go: async (target, opts) => (calls.push(["go", target, opts]), { ok: true, dryRun: false, itemKey: "ABC-1", need: { kind: "ci", detail: "", priority: 1 }, action: "open-url" }),
    sessions: { adapter, ctx: { now: 0, env: {} }, label: "sessions (fake)" },
    openUrl: async (url) => void calls.push(["open", url]),
    runOpen: async (line) => void calls.push(["run", line]),
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
  };
});

const req = (method: string, path: string, body?: unknown, token: string | null = TOKEN) =>
  handle(new Request(`http://x${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), deps);

describe("work serve API", () => {
  describe("static files", () => {
    test("serves the dashboard page without a token", async () => {
      expect((await req("GET", "/", undefined, null)).status).toBe(200);
    });

    test("serves the page as it was when the server started", async () => {
      deps.files = new Map([["/app.js", new TextEncoder().encode("// loaded at start")]]);
      expect(await (await req("GET", "/app.js", undefined, null)).text()).toBe("// loaded at start");
    });

    test("loads every listed file at start", () => {
      expect([...loadStatic(join(ROOT, "web"), join(ROOT, "assets")).keys()]).toContain("/app.js");
    });

    test("serves nothing outside the listed files", async () => {
      expect((await req("GET", "/../package.json", undefined, null)).status).toBe(404);
    });
  });

  describe("without the token", () => {
    test("refuses API calls", async () => {
      expect((await req("GET", "/api/state", undefined, null)).status).toBe(401);
    });

    test("refuses a wrong token", async () => {
      expect((await req("GET", "/api/state", undefined, "nope")).status).toBe(401);
    });
  });

  describe("GET /api/state", () => {
    test("says which need kinds can start an agent", async () => {
      expect((await (await req("GET", "/api/state")).json()).playbookKinds).toEqual(["review", "ci"]);
    });

    test("says when there is no update", async () => {
      expect((await (await req("GET", "/api/state")).json()).update).toBeNull();
    });

    describe("with a new version installed", () => {
      beforeEach(() => {
        deps.update = () => ({ kind: "restart" });
      });

      test("asks for a restart", async () => {
        expect((await (await req("GET", "/api/state")).json()).update).toEqual({ kind: "restart" });
      });
    });

    test("doesn't offer the Orbit chart unless asked to", async () => {
      expect((await (await req("GET", "/api/state")).json()).orbit).toBe(false);
    });

    describe("with Orbit turned on", () => {
      beforeEach(() => {
        deps.orbit = true;
      });

      test("offers the Orbit chart", async () => {
        expect((await (await req("GET", "/api/state")).json()).orbit).toBe(true);
      });
    });
  });

  describe("POST /api/restart", () => {
    describe("on a server that can restart itself", () => {
      let restarts: number;
      beforeEach(() => {
        restarts = 0;
        deps.restart = () => void restarts++;
      });

      test("restarts the server", async () => {
        await req("POST", "/api/restart");
        expect(restarts).toBe(1);
      });

      test("answers before the server goes", async () => {
        expect(await (await req("POST", "/api/restart")).json()).toEqual({ ok: true });
      });

      test("is refused without the token", async () => {
        expect((await req("POST", "/api/restart", undefined, null)).status).toBe(401);
      });

      test("restarts nothing without the token", async () => {
        await req("POST", "/api/restart", undefined, null);
        expect(restarts).toBe(0);
      });

      test("tells the dashboard it can", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.restart).toBe(true);
      });
    });

    describe("on a server whose replacement won't start", () => {
      beforeEach(() => {
        deps.restart = () => {
          throw new Error("couldn't start bun again");
        };
      });

      test("says why", async () => {
        expect(await (await req("POST", "/api/restart")).json()).toEqual({ ok: false, error: "couldn't start bun again" });
      });

      test("answers that the server failed", async () => {
        expect((await req("POST", "/api/restart")).status).toBe(500);
      });
    });

    describe("on a server that can't", () => {
      test("says so", async () => {
        expect((await req("POST", "/api/restart")).status).toBe(501);
      });

      test("tells the dashboard it can't", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.restart).toBe(false);
      });
    });
  });

  describe("POST /api/update", () => {
    let restarts: number;
    let updates: number;
    /** A server whose update goes this way: finds a version, finds none, or can't. */
    const updating = (outcome: boolean | Error) => {
      deps.restart = () => void restarts++;
      deps.updateNow = async () => {
        updates++;
        if (outcome instanceof Error) throw outcome;
        return outcome;
      };
    };

    beforeEach(() => {
      restarts = 0;
      updates = 0;
    });

    describe("when there is a new version", () => {
      beforeEach(() => updating(true));

      test("installs it", async () => {
        await req("POST", "/api/update");
        expect(updates).toBe(1);
      });

      test("restarts into it", async () => {
        await req("POST", "/api/update");
        expect(restarts).toBe(1);
      });

      test("says it updated", async () => {
        expect(await (await req("POST", "/api/update")).json()).toEqual({ ok: true, updated: true });
      });

      test("tells the dashboard it can update", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.update).toBe(true);
      });

      test("is refused without the token", async () => {
        expect((await req("POST", "/api/update", undefined, null)).status).toBe(401);
      });

      test("installs nothing without the token", async () => {
        await req("POST", "/api/update", undefined, null);
        expect(updates).toBe(0);
      });
    });

    describe("when there is nothing new after all", () => {
      beforeEach(() => updating(false));

      test("says it didn't update", async () => {
        expect(await (await req("POST", "/api/update")).json()).toEqual({ ok: true, updated: false });
      });

      test("doesn't restart", async () => {
        await req("POST", "/api/update");
        expect(restarts).toBe(0);
      });
    });

    describe("when the install can't be updated", () => {
      beforeEach(() => updating(new Error('Not updating: the install is on branch "wip", not "main". Switch back, then run work update.')));

      test("says why", async () => {
        expect((await (await req("POST", "/api/update")).json()).error).toBe('Not updating: the install is on branch "wip", not "main". Switch back, then run work update.');
      });

      test("answers that it conflicts with the install's state", async () => {
        expect((await req("POST", "/api/update")).status).toBe(409);
      });

      test("doesn't restart", async () => {
        await req("POST", "/api/update");
        expect(restarts).toBe(0);
      });
    });

    describe("on a server that can update but not restart itself", () => {
      beforeEach(() => {
        deps.updateNow = async () => true;
      });

      test("is refused", async () => {
        expect((await req("POST", "/api/update")).status).toBe(501);
      });

      test("tells the dashboard it can't update", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.update).toBe(false);
      });
    });
  });

  describe("what's new", () => {
    describe("on a server restarted into a new version", () => {
      const changes = { version: "abc123", added: [{ text: "A what's new panel", pr: 21 }], fixed: [] };
      beforeEach(() => {
        deps.whatsNew = changes;
      });

      test("is in the state the dashboard gets", async () => {
        expect((await (await req("GET", "/api/state")).json()).whatsNew).toEqual(changes);
      });
    });

    describe("on a server with nothing new", () => {
      test("is null", async () => {
        expect((await (await req("GET", "/api/state")).json()).whatsNew).toBeNull();
      });
    });
  });

  describe("the browser tab's icon", () => {
    test("is served at /favicon.ico, without a token", async () => {
      expect((await req("GET", "/favicon.ico", undefined, null)).status).toBe(200);
    });

    test("is a PNG", async () => {
      expect((await req("GET", "/favicon.ico", undefined, null)).headers.get("content-type")).toBe("image/png");
    });

    test("is named by the page", async () => {
      expect(await (await req("GET", "/", undefined, null)).text()).toContain('<link rel="icon" type="image/png" href="/icon-256.png">');
    });
  });

  describe("POST /api/go", () => {
    test("passes the target and session flag to go", async () => {
      await req("POST", "/api/go", { target: "pr:7", session: true });
      expect(calls[0]).toEqual(["go", "pr:7", { session: true, forceNew: false }]);
    });

    test("asks for a new session when told to", async () => {
      await req("POST", "/api/go", { target: "pr:7", session: true, new: true });
      expect(calls[0]).toEqual(["go", "pr:7", { session: true, forceNew: true }]);
    });

    test("needs a target", async () => {
      expect((await req("POST", "/api/go", {})).status).toBe(400);
    });
  });

  describe("GET /api/screen", () => {
    test("reads the session's own tab", async () => {
      await req("GET", "/api/screen?session=SF-1");
      expect(calls[0]?.slice(0, 2)).toEqual(["read", "WS-1"]);
    });

    test("refuses a session that isn't in the snapshot", async () => {
      expect((await req("GET", "/api/screen?session=SF-OTHER")).status).toBe(404);
    });
  });

  describe("POST /api/send", () => {
    test("presses an allowed key", async () => {
      await req("POST", "/api/send", { session: "SF-1", key: "escape" });
      expect(calls[0]?.at(-1)).toEqual({ key: "escape" });
    });

    test("refuses a key outside the allowlist", async () => {
      expect((await req("POST", "/api/send", { session: "SF-1", key: "cmd+q" })).status).toBe(400);
    });

    test("presses Enter after text when asked to submit", async () => {
      await req("POST", "/api/send", { session: "SF-1", text: "yes", submit: true });
      expect(calls.map((c) => c.at(-1))).toEqual([{ text: "yes" }, { key: "enter" }]);
    });

    test("refuses text with control characters", async () => {
      expect((await req("POST", "/api/send", { session: "SF-1", text: "a\u001b[2J" })).status).toBe(400);
    });

    test("refuses a session that isn't in the snapshot", async () => {
      expect((await req("POST", "/api/send", { session: "SF-OTHER", key: "enter" })).status).toBe(404);
    });

    describe("with a reply that starts with the shell shortcut", () => {
      test("refuses it", async () => {
        expect((await req("POST", "/api/send", { session: "SF-1", text: "!ls" })).status).toBe(400);
      });

      test("sends nothing", async () => {
        await req("POST", "/api/send", { session: "SF-1", text: "  !ls", submit: true });
        expect(calls).toEqual([]);
      });
    });

    describe("to a workspace with no agent recorded by the hook", () => {
      beforeEach(() => {
        deps.snapshot = () => snap([session({ source: "cmux", surfaceId: undefined, workspaceRef: "workspace:9" })]);
      });

      test("refuses to type into it", async () => {
        expect((await req("POST", "/api/send", { session: "workspace:9", text: "ls" })).status).toBe(403);
      });

      test("sends nothing", async () => {
        await req("POST", "/api/send", { session: "workspace:9", text: "ls" });
        expect(calls).toEqual([]);
      });

      test("refuses to read its screen", async () => {
        expect((await req("GET", "/api/screen?session=workspace:9")).status).toBe(403);
      });
    });
  });

  describe("POST /api/open", () => {
    beforeEach(() => {
      const base = snap([session({})]);
      deps.snapshot = () => ({
        ...base,
        myPrs: [{ itemKey: "ABC-1", pr: { number: 8649, title: "t", url: "https://github.com/acme/app/pull/8649", repo: "acme/app", author: "me" } as never, status: "CI failing", waitingOn: "me", since: null }],
      });
    });

    test("opens a PR from the snapshot", async () => {
      await req("POST", "/api/open", { pr: 8649 });
      expect(calls).toEqual([["open", "https://github.com/acme/app/pull/8649"]]);
    });

    test("refuses a PR that isn't in the snapshot", async () => {
      expect((await req("POST", "/api/open", { pr: 1 })).status).toBe(404);
    });

    test("never opens a URL it's given", async () => {
      await req("POST", "/api/open", { pr: "https://evil.example" });
      expect(calls).toEqual([]);
    });

    describe("when opening couldn't reuse a tab", () => {
      beforeEach(() => {
        deps.openUrl = async () => "Opened a new tab: allow it in Automation";
      });

      test("passes the note on to the dashboard", async () => {
        const r = await (await req("POST", "/api/open", { pr: 8649 })).json();
        expect(r.note).toBe("Opened a new tab: allow it in Automation");
      });
    });
  });

  describe("POST /api/merge", () => {
    const mine = (over: object = {}) => ({
      itemKey: "ABC-1", pr: { number: 8649, title: "t", url: "https://github.com/acme/app/pull/8649", repo: "acme/app", author: "me" } as never,
      status: "approved, ready to merge", waitingOn: "me" as const, since: null, ready: true as const, ...over,
    });

    beforeEach(() => {
      deps.snapshot = () => ({ ...snap([]), myPrs: [mine()] });
      deps.mergePr = async (pr) => (calls.push(["merge", pr.url]), { ok: true, outcome: "queued" });
    });

    test("merges a ready PR of yours", async () => {
      await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" });
      expect(calls).toEqual([["merge", "https://github.com/acme/app/pull/8649"]]);
    });

    test("says how the merge went", async () => {
      const r = await (await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" })).json();
      expect(r.outcome).toBe("queued");
    });

    test("refuses the same number in another repo", async () => {
      expect((await req("POST", "/api/merge", { pr: 8649, repo: "acme/other" })).status).toBe(404);
    });

    describe("a PR that isn't ready", () => {
      beforeEach(() => {
        deps.snapshot = () => ({ ...snap([]), myPrs: [mine({ ready: undefined, status: "approved · CI failing" })] });
      });

      test("is refused", async () => {
        expect((await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" })).status).toBe(409);
      });

      test("isn't merged", async () => {
        await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" });
        expect(calls).toEqual([]);
      });
    });

    describe("when the PR is no longer ready on the code host", () => {
      beforeEach(() => {
        deps.mergePr = async () => ({ ok: false, reason: "its checks haven't reported yet" });
      });

      test("is refused", async () => {
        expect((await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" })).status).toBe(409);
      });

      test("says why", async () => {
        const r = await (await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" })).json();
        expect(r.error).toBe("Not merged: its checks haven't reported yet");
      });
    });

    describe("with a code host that can't merge", () => {
      beforeEach(() => {
        deps.mergePr = undefined;
      });

      test("answers that it can't", async () => {
        expect((await req("POST", "/api/merge", { pr: 8649, repo: "acme/app" })).status).toBe(501);
      });

      test("tells the dashboard to show no merge button", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.merge).toBe(false);
      });
    });
  });

  describe("POST /api/tool", () => {
    const agent = session({ hookSessionId: "abc-1", cwd: "/Users/me/app" });

    beforeEach(() => {
      deps.snapshot = () => snap([agent]);
      deps.tools = {
        config: {
          gs: { url: "http://127.0.0.1:4777", show: "tab", remote: true, links: { agent: "/#/{project}/{sessionId}/timeline" } },
          wr: { url: "http://localhost:4747", links: { worktree: "/#/{pathHash}" } },
        },
        list: () => [],
        proxyOrigin: "https://mac.example.ts.net:8443",
      };
    });

    const tool = async (b: unknown) => (await req("POST", "/api/tool", b)).json();

    test("gives the tool's home page", async () => {
      expect((await tool({ tool: "gs" })).url).toBe("http://127.0.0.1:4777/");
    });

    test("gives the tool's page for an agent", async () => {
      expect((await tool({ tool: "gs", agent: "SF-1" })).url).toBe("http://127.0.0.1:4777/#/-Users-me-app/abc-1/timeline");
    });

    test("gives a remote tool's page through the pass-through too", async () => {
      expect((await tool({ tool: "gs" })).proxied).toMatch(/^https:\/\/mac\.example\.ts\.net:8443\/gs\/[0-9a-f]{32}\/$/);
    });

    test("gives no pass-through for a tool that isn't remote", async () => {
      expect((await tool({ tool: "wr" })).proxied).toBeUndefined();
    });

    test("refuses a tool not in the config", async () => {
      expect((await req("POST", "/api/tool", { tool: "nope" })).status).toBe(404);
    });

    test("refuses an agent that isn't in the snapshot", async () => {
      expect((await req("POST", "/api/tool", { tool: "gs", agent: "SF-9" })).status).toBe(404);
    });

    test("refuses a PR that has no worktree here", async () => {
      expect((await tool({ tool: "wr", pr: 1, repo: "acme/app" })).error).toBe("that PR has no worktree here");
    });

    describe("on the Mac", () => {
      beforeEach(() => tool({ tool: "wr", onMac: true }));

      test("opens the page on this computer", () => {
        expect(calls).toEqual([["open", "http://localhost:4747/"]]);
      });
    });

    describe("on the Mac, for a tool with its own open command", () => {
      beforeEach(() => {
        deps.tools!.config.wr!.open = "launch --at={url}";
        return tool({ tool: "wr", onMac: true });
      });

      test("runs the command with the page, in place of opening a link", () => {
        expect(calls).toEqual([["run", "launch --at='http://localhost:4747/'"]]);
      });
    });

    describe("with a worktree on the PR's branch", () => {
      beforeEach(() => {
        deps.snapshot = () => ({
          ...snap([]),
          myPrs: [{ itemKey: "ABC-1", pr: { number: 9, repo: "acme/app", branch: "ABC-1-x" } as never, status: "", waitingOn: "me" as const, since: null }],
          items: [{ key: "ABC-1", worktrees: [{ repo: "app", path: "/w/other", branch: "main" }, { repo: "app", path: "/w/abc", branch: "ABC-1-x" }] } as never],
        });
      });

      test("gives the tool's page for the worktree on the PR's branch", async () => {
        expect((await tool({ tool: "wr", pr: 9, repo: "acme/app" })).url).toBe("http://localhost:4747/#/9c89bd0e4a3a"); // SHA-1 of /w/abc
      });
    });

    describe("for a factory's ticket", () => {
      beforeEach(() => {
        const ticket = { key: "CHK-7", title: "Receipt email", status: "To Do", statusCategory: "new", url: "https://tracker.test/browse/CHK-7" };
        const factory = buildFeature({ name: "Checkout v2", tickets: [ticket], links: [] }, [], []);
        deps.snapshot = () => ({ ...snap([]), features: [factory] });
        deps.tools!.config.gs!.links = { ticket: "/#run={feature}&ticket={key}" };
      });

      test("gives the tool's page for that ticket", async () => {
        expect((await tool({ tool: "gs", feature: "Checkout v2", ticket: "CHK-7" })).url).toBe("http://127.0.0.1:4777/#run=Checkout%20v2&ticket=CHK-7");
      });

      test("refuses a ticket the factory doesn't have", async () => {
        expect((await tool({ tool: "gs", feature: "Checkout v2", ticket: "CHK-99" })).error).toBe("no such ticket in a factory here");
      });

      test("refuses a factory that isn't in the snapshot", async () => {
        expect((await req("POST", "/api/tool", { tool: "gs", feature: "Nowhere", ticket: "CHK-7" })).status).toBe(404);
      });

      test("refuses a tool with no ticket link", async () => {
        expect((await tool({ tool: "wr", feature: "Checkout v2", ticket: "CHK-7" })).error).toBe("wr has no page for tickets");
      });
    });

    describe("for a past session on a factory's ticket", () => {
      const past = { sessionId: "past-1", source: "claude-transcripts", project: "-w-old-folder", branches: ["CHK-7-receipt"], prs: [], startedAt: "2026-11-01T09:00:00.000Z", endedAt: "2026-11-01T10:00:00.000Z" };
      const other = { ...past, sessionId: "past-2", branches: ["CHK-8-other"] };

      beforeEach(() => {
        const ticket = { key: "CHK-7", title: "Receipt email", status: "To Do", statusCategory: "new", url: "https://tracker.test/browse/CHK-7" };
        const factory = buildFeature({ name: "Checkout v2", tickets: [ticket], links: [] }, [], [], undefined, (w) => (w.key === "CHK-7" ? [{ id: "past-1", role: "built", startedAt: past.startedAt, endedAt: past.endedAt, otherPrs: 0 }] : []));
        deps.snapshot = () => ({ ...snap([]), features: [factory] });
        deps.history = () => [past, other];
      });

      test("gives the tool's agent page for it, in the folder its transcript is in", async () => {
        expect((await tool({ tool: "gs", session: "past-1", feature: "Checkout v2", ticket: "CHK-7" })).url).toBe("http://127.0.0.1:4777/#/-w-old-folder/past-1/timeline");
      });

      test("refuses a session the history has but the ticket doesn't list", async () => {
        expect((await tool({ tool: "gs", session: "past-2", feature: "Checkout v2", ticket: "CHK-7" })).error).toBe("no such session on a ticket here");
      });

      test("refuses a ticket the factory doesn't have", async () => {
        expect((await req("POST", "/api/tool", { tool: "gs", session: "past-1", feature: "Checkout v2", ticket: "CHK-99" })).status).toBe(404);
      });

      test("refuses a tool with no agent link", async () => {
        expect((await tool({ tool: "wr", session: "past-1", feature: "Checkout v2", ticket: "CHK-7" })).error).toBe("wr has no page for that session");
      });

      test("refuses a tool whose agent link needs a folder the history doesn't keep", async () => {
        deps.tools!.config.gs!.links = { agent: "/#/{cwd}/{sessionId}" };
        expect((await tool({ tool: "gs", session: "past-1", feature: "Checkout v2", ticket: "CHK-7" })).error).toBe("gs has no page for that session");
      });
    });

    describe("without tools configured", () => {
      beforeEach(() => {
        delete deps.tools;
      });

      test("has none", async () => {
        expect((await req("POST", "/api/tool", { tool: "gs" })).status).toBe(404);
      });
    });
  });

  describe("POST /api/retarget", () => {
    const mine = (belowMerged?: number) => ({
      itemKey: "ABC-1", pr: { number: 9, title: "t", url: "https://github.com/acme/app/pull/9", repo: "acme/app", author: "me", ...(belowMerged && { belowMerged }) } as never,
      status: "#7 below it merged · retarget to main", waitingOn: "me" as const, since: null,
    });

    beforeEach(() => {
      deps.snapshot = () => ({ ...snap([]), myPrs: [mine(7)] });
      deps.retargetPr = async (pr) => (calls.push(["retarget", pr.url]), { ok: true, base: "main" });
    });

    test("retargets a PR of yours whose stack below has merged", async () => {
      await req("POST", "/api/retarget", { pr: 9, repo: "acme/app" });
      expect(calls).toEqual([["retarget", "https://github.com/acme/app/pull/9"]]);
    });

    test("says the branch it merges into now", async () => {
      expect((await (await req("POST", "/api/retarget", { pr: 9, repo: "acme/app" })).json()).base).toBe("main");
    });

    test("refuses the same number in another repo", async () => {
      expect((await req("POST", "/api/retarget", { pr: 9, repo: "acme/other" })).status).toBe(404);
    });

    describe("a PR whose stack below hasn't merged", () => {
      beforeEach(() => {
        deps.snapshot = () => ({ ...snap([]), myPrs: [mine()] });
      });

      test("refuses it", async () => {
        expect((await req("POST", "/api/retarget", { pr: 9, repo: "acme/app" })).status).toBe(409);
      });

      test("doesn't retarget it", async () => {
        await req("POST", "/api/retarget", { pr: 9, repo: "acme/app" });
        expect(calls).toEqual([]);
      });
    });

    describe("when the code host can't retarget", () => {
      beforeEach(() => {
        delete deps.retargetPr;
      });

      test("says so", async () => {
        expect((await req("POST", "/api/retarget", { pr: 9, repo: "acme/app" })).status).toBe(501);
      });
    });

    describe("when the code host refuses", () => {
      beforeEach(() => {
        deps.retargetPr = async () => ({ ok: false, reason: "the PR below it hasn't merged" });
      });

      test("passes on its reason", async () => {
        expect((await (await req("POST", "/api/retarget", { pr: 9, repo: "acme/app" })).json()).error).toBe("Not retargeted: the PR below it hasn't merged");
      });
    });
  });

  describe("asking for the state over HTTP", () => {
    let looked: number;

    beforeEach(() => {
      looked = 0;
      deps.looked = () => void looked++;
    });

    test("tells the server someone is looking", async () => {
      await req("GET", "/api/state");
      expect(looked).toBe(1);
    });
  });

  describe("POST /api/refresh", () => {
    beforeEach(() => {
      deps.refreshNow = async () => (calls.push(["refresh"]), "2026-12-01T12:05:00.000Z");
    });

    test("reads every source again", async () => {
      await req("POST", "/api/refresh", {});
      expect(calls).toEqual([["refresh"]]);
    });

    test("says when the new read was made", async () => {
      expect((await (await req("POST", "/api/refresh", {})).json()).generatedAt).toBe("2026-12-01T12:05:00.000Z");
    });

    test("tells the dashboard it can refresh", async () => {
      expect((await (await req("GET", "/api/state")).json()).can.refresh).toBe(true);
    });

    describe("when the read fails", () => {
      beforeEach(() => {
        deps.refreshNow = async () => {
          throw new Error("the read failed; the server's log says why");
        };
      });

      test("says so", async () => {
        expect((await (await req("POST", "/api/refresh", {})).json()).error).toBe("the read failed; the server's log says why");
      });
    });

    describe("for one factory", () => {
      beforeEach(() => {
        const factory = buildFeature({ name: "Checkout v2", tickets: [], links: [] }, [], []);
        deps.snapshot = () => ({ ...snap([]), features: [factory] });
        deps.refreshNow = async (feature) => (calls.push(["refresh", feature]), "2026-12-01T12:05:00.000Z");
      });

      test("reads just that factory", async () => {
        await req("POST", "/api/refresh", { feature: "Checkout v2" });
        expect(calls).toEqual([["refresh", "Checkout v2"]]);
      });

      test("says when the new read was made", async () => {
        expect((await (await req("POST", "/api/refresh", { feature: "Checkout v2" })).json()).generatedAt).toBe("2026-12-01T12:05:00.000Z");
      });

      describe("whose read fails", () => {
        beforeEach(() => {
          deps.refreshNow = async () => {
            throw new Error("Couldn't read it (jira): Jira 401: unauthorised");
          };
        });

        test("says the source failed", async () => {
          expect((await req("POST", "/api/refresh", { feature: "Checkout v2" })).status).toBe(502);
        });

        test("says why", async () => {
          expect((await (await req("POST", "/api/refresh", { feature: "Checkout v2" })).json()).error).toBe("Couldn't read it (jira): Jira 401: unauthorised");
        });
      });

      describe("that isn't configured", () => {
        test("is not found", async () => {
          expect((await req("POST", "/api/refresh", { feature: "Search revamp" })).status).toBe(404);
        });

        test("reads nothing", async () => {
          await req("POST", "/api/refresh", { feature: "Search revamp" });
          expect(calls).toEqual([]);
        });
      });

      describe("named by something other than a string", () => {
        test("is refused", async () => {
          expect((await req("POST", "/api/refresh", { feature: 7 })).status).toBe(400);
        });
      });
    });

    describe("without a factory named", () => {
      test("reads every factory too", async () => {
        deps.refreshNow = async (feature) => (calls.push(["refresh", feature]), "2026-12-01T12:05:00.000Z");
        await req("POST", "/api/refresh", {});
        expect(calls).toEqual([["refresh", undefined]]);
      });
    });

    describe("pressed on a server that checks for new versions", () => {
      beforeEach(() => {
        deps.checkVersion = async () => void calls.push(["check version"]);
      });

      test("asks GitHub for a new version", async () => {
        await req("POST", "/api/refresh", {});
        expect(calls).toContainEqual(["check version"]);
      });

      describe("for one factory (opening it, not a press)", () => {
        beforeEach(() => {
          deps.snapshot = () => ({ ...snap([]), features: [buildFeature({ name: "Checkout v2", tickets: [], links: [] }, [], [])] });
        });

        test("doesn't ask GitHub", async () => {
          await req("POST", "/api/refresh", { feature: "Checkout v2" });
          expect(calls).toEqual([["refresh"]]);
        });
      });

      describe("while GitHub doesn't answer", () => {
        beforeEach(() => {
          deps.checkVersion = () => new Promise(() => {});
        });

        test("refreshes without waiting for it", async () => {
          expect((await (await req("POST", "/api/refresh", {})).json()).generatedAt).toBe("2026-12-01T12:05:00.000Z");
        });
      });

      describe("when the version check fails", () => {
        beforeEach(() => {
          deps.checkVersion = async () => {
            throw new Error("Could not resolve host: github.com");
          };
        });

        test("still refreshes", async () => {
          expect((await (await req("POST", "/api/refresh", {})).json()).ok).toBe(true);
        });
      });
    });

    describe("on a server that can't refresh on demand", () => {
      beforeEach(() => {
        deps.refreshNow = undefined;
      });

      test("is refused", async () => {
        expect((await req("POST", "/api/refresh", {})).status).toBe(501);
      });

      test("tells the dashboard to show no Refresh now", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.refresh).toBe(false);
      });
    });
  });

  describe("POST /api/rerun", () => {
    const mine = (ci: string) => ({
      itemKey: "ABC-1", pr: { number: 8649, title: "t", url: "https://github.com/acme/app/pull/8649", repo: "acme/app", author: "me", ci } as never,
      status: "CI failing, fix before review", waitingOn: "me" as const, since: null,
    });

    beforeEach(() => {
      deps.snapshot = () => ({ ...snap([]), myPrs: [mine("FAILURE")] });
      deps.rerunCi = async (pr) => (calls.push(["rerun", pr.url]), { ok: true, runs: 2 });
    });

    test("reruns a failing PR of yours", async () => {
      await req("POST", "/api/rerun", { pr: 8649, repo: "acme/app" });
      expect(calls).toEqual([["rerun", "https://github.com/acme/app/pull/8649"]]);
    });

    test("says how many runs it restarted", async () => {
      expect((await (await req("POST", "/api/rerun", { pr: 8649, repo: "acme/app" })).json()).runs).toBe(2);
    });

    test("refuses the same number in another repo", async () => {
      expect((await req("POST", "/api/rerun", { pr: 8649, repo: "acme/other" })).status).toBe(404);
    });

    describe("a PR whose CI isn't failing", () => {
      beforeEach(() => {
        deps.snapshot = () => ({ ...snap([]), myPrs: [mine("SUCCESS")] });
      });

      test("is refused", async () => {
        expect((await req("POST", "/api/rerun", { pr: 8649, repo: "acme/app" })).status).toBe(409);
      });
    });

    describe("when the code host can't rerun it", () => {
      beforeEach(() => {
        deps.rerunCi = async () => ({ ok: false, reason: "no failed GitHub Actions runs on its latest commit" });
      });

      test("says why", async () => {
        const r = await (await req("POST", "/api/rerun", { pr: 8649, repo: "acme/app" })).json();
        expect(r.error).toBe("Not rerun: no failed GitHub Actions runs on its latest commit");
      });
    });

    describe("with a code host that can't rerun CI", () => {
      beforeEach(() => {
        deps.rerunCi = undefined;
      });

      test("tells the dashboard to show no rerun button", async () => {
        expect((await (await req("GET", "/api/state")).json()).can.rerun).toBe(false);
      });
    });
  });

  describe("POST /api/focus", () => {
    test("focuses the session's tab", async () => {
      await req("POST", "/api/focus", { session: "SF-1" });
      expect(calls[0]).toEqual(["focus", "WS-1", { now: 0, env: {} }, "SF-1"]);
    });

    describe("an agent inside a desktop app", () => {
      const url = "conductor://workspace?id=00000000-1111-2222-3333-444444444444";

      beforeEach(() => {
        deps.snapshot = () => snap([session({ workspaceRef: "", surfaceId: undefined, hookSessionId: "H-1", app: { name: "Conductor", url } })]);
      });

      test("opens it in the app", async () => {
        await req("POST", "/api/focus", { session: "H-1" });
        expect(calls).toEqual([["open", url]]);
      });
    });

    describe("an app link that isn't one an app builds", () => {
      beforeEach(() => {
        deps.snapshot = () => snap([session({ workspaceRef: "", surfaceId: undefined, hookSessionId: "H-1", app: { name: "Conductor", url: "https://evil.example" } })]);
      });

      test("is refused", async () => {
        expect((await req("POST", "/api/focus", { session: "H-1" })).status).toBe(400);
      });

      test("opens nothing", async () => {
        await req("POST", "/api/focus", { session: "H-1" });
        expect(calls).toEqual([]);
      });
    });
  });
});

describe("tokenOk", () => {
  test("accepts the exact token", () => {
    expect(tokenOk(TOKEN, TOKEN)).toBe(true);
  });

  test("rejects a prefix of it", () => {
    expect(tokenOk(TOKEN.slice(0, 5), TOKEN)).toBe(false);
  });
});

describe("isShellShortcut", () => {
  test("spots a reply starting with !", () => {
    expect(isShellShortcut("!rm -rf x")).toBe(true);
  });

  test("spots it after leading spaces", () => {
    expect(isShellShortcut("   !ls")).toBe(true);
  });

  test("allows ! later in the text", () => {
    expect(isShellShortcut("Yes, do it!")).toBe(false);
  });
});

describe("cleanText", () => {
  test("keeps ordinary text", () => {
    expect(cleanText("Yes, go ahead")).toBe("Yes, go ahead");
  });

  test("rejects a newline", () => {
    expect(cleanText("a\nb")).toBeUndefined();
  });
});

describe("loadOrCreateToken", () => {
  let path: string;

  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), "work-token-")), "serve-token");
  });

  test("creates a file only the owner can read", () => {
    loadOrCreateToken(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("reuses an existing token", () => {
    writeFileSync(path, "kept\n");
    expect(loadOrCreateToken(path)).toBe("kept");
  });
});

describe("sameSnapshot", () => {
  test("ignores when it was generated", () => {
    expect(sameSnapshot(snap([]), { ...snap([]), generatedAt: "later" })).toBe(true);
  });

  test("notices a session that started waiting", () => {
    expect(sameSnapshot(snap([session({ waiting: false })]), snap([session({ waiting: true })]))).toBe(false);
  });
});

describe("collectInputs", () => {
  describe("refreshing only sessions", () => {
    test("keeps the other ports' results", async () => {
      const dir = mkdtempSync(join(tmpdir(), "work-inputs-"));
      const out = join(dir, "wt.json");
      writeFileSync(out, JSON.stringify([{ repo: "r", path: "/p", branch: "ABC-1-x" }]));
      const cfg = parseConfig({
        worktrees: { adapter: "command", run: `cat ${out}` },
        codeHost: { adapter: "none" },
        sessions: { adapter: "command", run: "echo '[]'" },
      });
      const first = await collectInputs(cfg);
      writeFileSync(out, "[]");
      const next = await collectInputs(cfg, { ports: ["sessions"], features: "none" }, first);
      expect(next.worktrees.map((w) => w.branch)).toEqual(["ABC-1-x"]);
    });
  });
});

describe("pairingLines", () => {
  const url = "http://100.64.0.1:7777/#token=abc";
  const hasQr = (lines: string[]) => lines.some((l) => l.includes("\x1b[40m"));

  describe("on a host only this machine can reach", () => {
    let lines: string[];
    beforeEach(() => {
      lines = pairingLines("127.0.0.1", url);
    });

    test("draws no QR code", () => {
      expect(hasQr(lines)).toBe(false);
    });

    test("says why there's no QR code", () => {
      expect(lines.join("\n")).toContain("No QR code");
    });

    test("says how to reach it from a tablet", () => {
      expect(lines.join("\n")).toContain("--host tailscale");
    });
  });

  describe("on a host a tablet can reach", () => {
    let lines: string[];
    beforeEach(() => {
      lines = pairingLines("100.64.0.1", url, "/tmp/pair-qr.svg");
    });

    test("draws a QR code", () => {
      expect(hasQr(lines)).toBe(true);
    });

    test("prints the link as well", () => {
      expect(lines.join("\n")).toContain(url);
    });

    test("gives a link for this computer when there is one", () => {
      expect(pairingLines("100.64.0.1", url, undefined, "http://127.0.0.1:7777/#token=abc").join("\n")).toContain("On this computer: http://127.0.0.1:7777/#token=abc");
    });

    test("points to the QR code image", () => {
      expect(lines.join("\n")).toContain("open /tmp/pair-qr.svg");
    });
  });
});

describe("terminalQr", () => {
  let rows: string[];
  beforeEach(() => {
    rows = terminalQr("http://100.64.0.1:7777/#token=abc");
  });

  test("draws with background colours, not block characters", () => {
    expect(rows.join("").match(/[\u2580-\u259f]/)).toBeNull();
  });

  test("is square", () => {
    expect(rows.every((r) => r.split("\x1b[0m").length - 1 === rows.length)).toBe(true);
  });

  test("starts with a light quiet zone", () => {
    expect(rows[0]).not.toContain("\x1b[40m");
  });
});

describe("svgQr", () => {
  test("is an SVG image", () => {
    expect(svgQr("hello")).toStartWith("<svg");
  });
});

describe("tailscaleName", () => {
  test("reads the MagicDNS name without the trailing dot", () => {
    expect(tailscaleName(JSON.stringify({ Self: { DNSName: "laptop.tail1234.ts.net." } }))).toBe("laptop.tail1234.ts.net");
  });

  test("is undefined when MagicDNS is off", () => {
    expect(tailscaleName(JSON.stringify({ Self: { DNSName: "" } }))).toBeUndefined();
  });

  test("is undefined for output that isn't JSON", () => {
    expect(tailscaleName("Tailscale is stopped.")).toBeUndefined();
  });
});

describe("certNote", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const inDays = (d: number) => new Date(now.getTime() + d * 86_400_000);

  describe("with plenty of time left", () => {
    test("says when it expires", () => {
      expect(certNote({ validTo: inDays(90) }, now)).toContain("valid until 3 Mar 2027");
    });

    test("doesn't warn", () => {
      expect(certNote({ validTo: inDays(90) }, now)).not.toContain("⚠");
    });
  });

  describe("with under 30 days left", () => {
    test("warns with the days left", () => {
      expect(certNote({ validTo: inDays(12) }, now)).toContain("expires in 12 days");
    });

    test("says how to let Tailscale renew it", () => {
      expect(certNote({ validTo: inDays(12) }, now)).toContain("disconnect it for a minute");
    });
  });

  test("warns when it has expired", () => {
    expect(certNote({ validTo: inDays(-1) }, now)).toContain("expired on");
  });

  describe("when Tailscale couldn't get one", () => {
    test("passes on Tailscale's reason", () => {
      expect(certNote({ error: "lookup acme-v02.api.letsencrypt.org: i/o timeout" }, now)).toContain("i/o timeout");
    });

    test("says how to fix it", () => {
      expect(certNote({ error: "x" }, now)).toContain("disconnect it for a minute");
    });
  });
});

describe("groupAgents", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const minsAgo = (m: number) => new Date(now - m * 60_000).toISOString();
  const agent = (id: string, o: Partial<Session>): Session =>
    ({ workspaceRef: `workspace:${id}`, surfaceId: id, title: id, cwd: "/w", waiting: false, source: "hook", ...o }) as Session;

  describe("agents waiting on you", () => {
    test("come longest wait first", () => {
      const g = groupAgents([agent("new", { waiting: true, updatedAt: minsAgo(1) }), agent("old", { waiting: true, updatedAt: minsAgo(30) })], now);
      expect(g.waiting).toEqual(["old", "new"]);
    });

    test("stay waiting however long ago they asked", () => {
      expect(groupAgents([agent("a", { waiting: true, updatedAt: minsAgo(600) })], now).waiting).toEqual(["a"]);
    });

    test("include a cmux workspace that says it's waiting", () => {
      const s = agent("w", { waiting: true, source: "cmux", surfaceId: undefined, workspaceRef: "workspace:9" });
      expect(groupAgents([s], now).waiting).toEqual(["workspace:9"]);
    });
  });

  describe("agents not waiting", () => {
    test("come most recently active first", () => {
      const g = groupAgents([agent("earlier", { state: "working", updatedAt: minsAgo(20) }), agent("just-now", { state: "working", updatedAt: minsAgo(1) })], now);
      expect(g.active).toEqual(["just-now", "earlier"]);
    });

    test("stay active just after finishing a turn", () => {
      expect(groupAgents([agent("a", { state: "finished", updatedAt: minsAgo(5) })], now).active).toEqual(["a"]);
    });

    test("go quiet after an hour without activity", () => {
      expect(groupAgents([agent("a", { state: "working", updatedAt: minsAgo(61) })], now).quiet).toEqual(["a"]);
    });

    test("go quiet after the configured minutes without activity", () => {
      expect(groupAgents([agent("a", { state: "working", updatedAt: minsAgo(31) })], now, 30).quiet).toEqual(["a"]);
    });

    test("stay active within the configured minutes", () => {
      expect(groupAgents([agent("a", { state: "working", updatedAt: minsAgo(90) })], now, 120).active).toEqual(["a"]);
    });

    test("go quiet when it's not known when they were last active", () => {
      expect(groupAgents([agent("a", {})], now).quiet).toEqual(["a"]);
    });
  });

  test("tells apart agents outside cmux, which have no tab or workspace", () => {
    const outside = (id: string) => agent(id, { surfaceId: undefined, workspaceRef: "", hookSessionId: id, state: "working", updatedAt: minsAgo(1) });
    expect(new Set(groupAgents([outside("one"), outside("two")], now).active)).toEqual(new Set(["one", "two"]));
  });

  test("leaves out cmux workspaces with no agent and nothing waiting", () => {
    const g = groupAgents([agent("x", { source: "cmux" })], now);
    expect([...g.waiting, ...g.active, ...g.quiet]).toEqual([]);
  });
});

describe("work serve focus", () => {
  beforeEach(() => {
    const whole = focusSnapshot();
    deps.snapshot = () => whole;
    deps.focus = { names: ["work", "side", "personal"], view: (s, name) => focusView(s, RULES, name) };
  });

  const stateOf = async (query = "") => (await req("GET", `/api/state${query}`)).json();

  describe("GET /api/state", () => {
    describe("with no focus configured", () => {
      beforeEach(() => {
        delete deps.focus;
      });

      test("offers no focuses", async () => {
        expect((await stateOf()).focus).toBeNull();
      });
    });

    describe("without a focus asked for", () => {
      test("shows All", async () => {
        expect((await stateOf()).focus.current).toBe("");
      });

      test("names the focuses in config order", async () => {
        expect((await stateOf()).focus.names).toEqual(["work", "side", "personal"]);
      });

      test("hides nothing", async () => {
        expect((await stateOf()).focus.hidden).toEqual({ needs: 0, agents: 0, prs: 0, factories: 0 });
      });

      test("hides no factory", async () => {
        expect((await stateOf()).focus.hiddenFactories).toEqual([]);
      });
    });

    describe("with ?focus=side", () => {
      test("shows that focus", async () => {
        expect((await stateOf("?focus=side")).focus.current).toBe("side");
      });

      test("sends only that focus's PRs", async () => {
        expect((await stateOf("?focus=side")).snapshot.myPrs.map((p: { pr: { number: number } }) => p.pr.number)).toEqual([4]);
      });

      test("groups only that focus's agents", async () => {
        expect((await stateOf("?focus=side")).agents.waiting).toEqual(["SF-2"]);
      });

      test("names the factories it hides", async () => {
        expect((await stateOf("?focus=side")).focus.hiddenFactories).toEqual(["Checkout", "Allotment"]);
      });

      test("counts what it hides, by kind", async () => {
        expect((await stateOf("?focus=side")).focus.hidden).toEqual({ needs: 3, agents: 2, prs: 1, factories: 2 });
      });
    });

    describe("with a server default focus", () => {
      beforeEach(() => {
        deps.focus!.default = "work";
      });

      test("shows it to a page that hasn't asked", async () => {
        expect((await stateOf()).focus.current).toBe("work");
      });

      test("shows All to a page that asked for All", async () => {
        expect((await stateOf("?focus=")).focus.current).toBe("");
      });
    });

    describe("with a focus the config doesn't have", () => {
      test("shows All", async () => {
        expect((await stateOf("?focus=hobbies")).focus.current).toBe("");
      });
    });
  });

  describe("the live connection", () => {
    let sent: { type: string; focus?: { current: string } }[];
    let topics: Set<string>;
    let ws: ServerWebSocket<Viewer>;
    let socket: ReturnType<typeof stateSocket>;

    beforeEach(() => {
      sent = [];
      topics = new Set();
      socket = stateSocket(deps);
      ws = {
        data: socket.viewer(new URL("http://x/ws?token=t&focus=work")),
        send: (m: string) => void sent.push(JSON.parse(m)),
        subscribe: (t: string) => void topics.add(t),
        unsubscribe: (t: string) => void topics.delete(t),
      } as unknown as ServerWebSocket<Viewer>;
      socket.open(ws);
    });

    test("sends the focus asked for as it connects", () => {
      expect(sent[0]!.focus!.current).toBe("work");
    });

    test("listens for the read clock and its focus's state", () => {
      expect([...topics]).toEqual(["state", "view:work"]);
    });

    describe("when the page switches focus", () => {
      beforeEach(() => {
        socket.message(ws, JSON.stringify({ type: "focus", focus: "side" }));
      });

      test("sends the new focus's state", () => {
        expect(sent.at(-1)!.focus!.current).toBe("side");
      });

      test("moves it to the new focus's topic", () => {
        expect([...topics]).toEqual(["state", "view:side"]);
      });
    });

    describe("when a message isn't JSON", () => {
      test("ignores it", () => {
        socket.message(ws, "{nope");
        expect(sent).toHaveLength(1);
      });
    });

    describe("when the state changes", () => {
      let published: [string, { focus: { current: string } }][];
      beforeEach(() => {
        published = [];
        socket.publish({ publish: (t, d) => void published.push([t, JSON.parse(d)]), subscriberCount: (t) => (t === "view:work" || t === "view:" ? 1 : 0) });
      });

      test("sends each focus a page is on its own state", () => {
        expect(published.map(([t, m]) => [t, m.focus.current])).toEqual([["view:", ""], ["view:work", "work"]]);
      });
    });
  });
});
