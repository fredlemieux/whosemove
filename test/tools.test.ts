import { beforeEach, describe, expect, test } from "bun:test";
import { agentLink, checkTools, openCommand, parseTools, projectDir, proxiedPath, proxyTool, sessionLink, ticketLink, toolInfo, toolKey, worktreeLink, type ToolsConfig } from "../src/serve/tools";

const TOKEN = "t0ken-for-tests";

describe("parseTools", () => {
  test("is empty when the config has no tools", () => {
    expect(parseTools(undefined)).toEqual({});
  });

  test("shows a tool as a button unless it says otherwise", () => {
    expect(parseTools({ gs: { url: "http://127.0.0.1:4777" } }).gs!.show).toBe("button");
  });

  test("keeps a tool off other devices unless it says remote", () => {
    expect(parseTools({ gs: { url: "http://127.0.0.1:4777" } }).gs!.remote).toBe(false);
  });

  test("drops a trailing slash from the url", () => {
    expect(parseTools({ gs: { url: "http://127.0.0.1:4777/" } }).gs!.url).toBe("http://127.0.0.1:4777");
  });

  test("refuses a tool without a url", () => {
    expect(() => parseTools({ gs: {} })).toThrow('tools.gs needs a "url"');
  });

  test("refuses a url that isn't http or https", () => {
    expect(() => parseTools({ gs: { url: "file:///etc/passwd" } })).toThrow("must be http or https");
  });

  test("refuses an id that can't be part of a path", () => {
    expect(() => parseTools({ "Great Scott": { url: "http://127.0.0.1:4777" } })).toThrow("lowercase letters, digits and dashes");
  });

  test("refuses an unknown show", () => {
    expect(() => parseTools({ gs: { url: "http://127.0.0.1:4777", show: "window" } })).toThrow('must be "tab" or "button"');
  });

  describe("a ticket link", () => {
    test("is kept as the config gives it", () => {
      expect(parseTools({ gs: { url: "http://127.0.0.1:4777", links: { ticket: "/#run={feature}&ticket={key}" } } }).gs!.links!.ticket).toBe("/#run={feature}&ticket={key}");
    });

    test("is refused when it isn't a string", () => {
      expect(() => parseTools({ gs: { url: "http://127.0.0.1:4777", links: { ticket: 7 } } })).toThrow("tools.gs.links.ticket must be a string");
    });
  });

  describe("with an open command", () => {
    test("keeps the command", () => {
      expect(parseTools({ wr: { url: "http://localhost:4747", open: "launch {url}" } }).wr!.open).toBe("launch {url}");
    });

    test("refuses a command with no {url} in it", () => {
      expect(() => parseTools({ wr: { url: "http://localhost:4747", open: "launch" } })).toThrow("must be a command with {url} in it");
    });

    test("refuses it on a tool shown as a tab", () => {
      expect(() => parseTools({ wr: { url: "http://localhost:4747", show: "tab", open: "launch {url}" } })).toThrow('only works with show "button"');
    });
  });
});

describe("openCommand", () => {
  test("fills the page to open, quoted for the shell", () => {
    expect(openCommand({ url: "http://localhost:4747", open: "launch --at={url}" }, "http://localhost:4747/#/it's")).toBe(
      `launch --at='http://localhost:4747/#/it'\\''s'`,
    );
  });

  test("has nothing for a tool without an open command", () => {
    expect(openCommand({ url: "http://localhost:4747" }, "http://localhost:4747/")).toBeUndefined();
  });
});

describe("projectDir", () => {
  test("names a directory the way Claude Code's projects folder does", () => {
    expect(projectDir("/Users/me/.claude")).toBe("-Users-me--claude");
  });
});

describe("agentLink", () => {
  const tool = { url: "http://127.0.0.1:4777", links: { agent: "/#/{project}/{sessionId}/timeline" } };

  test("fills the agent's project and session", () => {
    expect(agentLink(tool, { hookSessionId: "abc-1", cwd: "/Users/me/app" })).toBe("http://127.0.0.1:4777/#/-Users-me-app/abc-1/timeline");
  });

  test("has nothing for an agent without a session id", () => {
    expect(agentLink(tool, { cwd: "/Users/me/app" })).toBeUndefined();
  });

  test("has nothing for a tool without an agent link", () => {
    expect(agentLink({ url: "http://127.0.0.1:4777" }, { hookSessionId: "abc-1", cwd: "/w" })).toBeUndefined();
  });

  describe("for an agent that moved away from the directory it started in", () => {
    let agent: { hookSessionId: string; cwd: string; project: string };

    beforeEach(() => {
      agent = { hookSessionId: "abc-1", cwd: "/Users/me/app/web", project: "-Users-me-app" };
    });

    test("fills {project} with its transcript's folder, not its current directory", () => {
      expect(agentLink(tool, agent)).toBe("http://127.0.0.1:4777/#/-Users-me-app/abc-1/timeline");
    });

    test("still fills {cwd} with its current directory", () => {
      const cwdTool = { url: "http://127.0.0.1:4777", links: { agent: "/open?dir={cwd}" } };
      expect(agentLink(cwdTool, agent)).toBe("http://127.0.0.1:4777/open?dir=%2FUsers%2Fme%2Fapp%2Fweb");
    });
  });
});

describe("worktreeLink", () => {
  test("fills the first 12 hex digits of the path's SHA-1", () => {
    expect(worktreeLink({ url: "http://localhost:4747", links: { worktree: "/#/{pathHash}" } }, { path: "/home/dev/worktrees/app/feature", branch: "b" }))
      .toBe("http://localhost:4747/#/404b20b5dd8a");
  });

  test("escapes a path placed in the link", () => {
    expect(worktreeLink({ url: "http://t", links: { worktree: "/?p={path}" } }, { path: "/a b", branch: "b" })).toBe("http://t/?p=%2Fa%20b");
  });
});

describe("ticketLink", () => {
  const tool = { url: "http://127.0.0.1:4777", links: { ticket: "/#run={feature}&ticket={key}" } };

  test("fills the factory's name and the ticket's key", () => {
    expect(ticketLink(tool, { feature: "checkout", key: "CHK-7" })).toBe("http://127.0.0.1:4777/#run=checkout&ticket=CHK-7");
  });

  test("encodes a name that isn't safe in an address", () => {
    expect(ticketLink(tool, { feature: "Checkout v2", key: "CHK-7" })).toBe("http://127.0.0.1:4777/#run=Checkout%20v2&ticket=CHK-7");
  });

  test("has nothing for a tool without a ticket link", () => {
    expect(ticketLink({ url: "http://127.0.0.1:4777" }, { feature: "checkout", key: "CHK-7" })).toBeUndefined();
  });
});

describe("toolKey", () => {
  test("differs between tools", () => {
    expect(toolKey(TOKEN, "a")).not.toBe(toolKey(TOKEN, "b"));
  });

  test("differs between servers' tokens", () => {
    expect(toolKey(TOKEN, "a")).not.toBe(toolKey("other", "a"));
  });
});

describe("proxiedPath", () => {
  test("puts the tool's own path after its id and key", () => {
    const tool = { url: "http://127.0.0.1:4777" };
    expect(proxiedPath(tool, "gs", TOKEN, "http://127.0.0.1:4777/#/p/s/timeline")).toBe(`/gs/${toolKey(TOKEN, "gs")}/#/p/s/timeline`);
  });
});

describe("checkTools", () => {
  test("counts any answer as up", async () => {
    expect(await checkTools({ gs: { url: "http://t" } }, (async () => new Response("", { status: 500 })) as unknown as typeof fetch)).toEqual({ gs: true });
  });

  test("counts no answer as down", async () => {
    expect(await checkTools({ gs: { url: "http://t" } }, (async () => { throw new Error("refused"); }) as unknown as typeof fetch)).toEqual({ gs: false });
  });
});

describe("toolInfo", () => {
  test("tells the page which links a tool has, not the links themselves", () => {
    expect(toolInfo({ gs: { url: "http://t", show: "tab", links: { agent: "/#/{sessionId}" } } }, { gs: true })).toEqual([
      { id: "gs", name: "gs", show: "tab", remote: false, ownOpen: false, up: true, links: { agent: true, worktree: false, ticket: false, session: true } },
    ]);
  });

  test("tells the page a tool is opened by its own command, not the command", () => {
    expect(toolInfo({ wr: { url: "http://t", open: "launch {url}" } }, { wr: true })[0]!.ownOpen).toBe(true);
  });
});

describe("toolInfo for a tool with a ticket link", () => {
  test("says it has one", () => {
    expect(toolInfo({ gs: { url: "http://t", links: { ticket: "/#run={feature}&ticket={key}" } } }, { gs: true })[0]!.links.ticket).toBe(true);
  });
});

describe("toolInfo for a tool whose agent link needs {cwd}", () => {
  test("says it has no page for a past session, whose folder the history doesn't keep", () => {
    expect(toolInfo({ gs: { url: "http://t", links: { agent: "/#/{cwd}/{sessionId}" } } }, { gs: true })[0]!.links.session).toBe(false);
  });
});

describe("sessionLink", () => {
  const past = { sessionId: "past-1", project: "-w-app" };

  test("fills the agent link with the session and the folder its transcript is in", () => {
    expect(sessionLink({ url: "http://t", links: { agent: "/#/{project}/{sessionId}" } }, past)).toBe("http://t/#/-w-app/past-1");
  });

  test("gives nothing for a tool with no agent link", () => {
    expect(sessionLink({ url: "http://t", links: { worktree: "/#/{pathHash}" } }, past)).toBeUndefined();
  });
});

describe("proxyTool", () => {
  const tools: ToolsConfig = { gs: { url: "http://127.0.0.1:4777", remote: true }, local: { url: "http://127.0.0.1:4747" } };
  const key = toolKey(TOKEN, "gs");
  let sent: Request[];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));
    return new Response("from tool", { headers: { "content-type": "text/plain" } });
  }) as unknown as typeof fetch;
  const call = (path: string, init?: RequestInit) => proxyTool(new Request(`http://proxy${path}`, init), tools, TOKEN, fetcher);

  beforeEach(() => {
    sent = [];
  });

  test("passes a request to the tool's own address", async () => {
    await call(`/gs/${key}/api/sessions?limit=2`);
    expect(sent[0]!.url).toBe("http://127.0.0.1:4777/api/sessions?limit=2");
  });

  test("returns the tool's answer", async () => {
    expect(await (await call(`/gs/${key}/`)).text()).toBe("from tool");
  });

  test("never passes on the dashboard's token", async () => {
    await call(`/gs/${key}/`, { headers: { authorization: "Bearer secret", cookie: "a=b" } });
    expect([sent[0]!.headers.get("authorization"), sent[0]!.headers.get("cookie")]).toEqual([null, null]);
  });

  test("refuses a wrong key", async () => {
    expect((await call(`/gs/${"0".repeat(32)}/`)).status).toBe(404);
  });

  test("refuses another tool's key", async () => {
    expect((await call(`/local/${key}/`)).status).toBe(404);
  });

  test("refuses a tool that isn't remote, even with its own key", async () => {
    expect((await call(`/local/${toolKey(TOKEN, "local")}/`)).status).toBe(404);
  });

  test("sends the bare key on to the folder, so the page's relative paths work", async () => {
    expect((await call(`/gs/${key}`)).headers.get("location")).toBe(`/gs/${key}/`);
  });

  test("says so when the tool doesn't answer", async () => {
    const down = (async () => { throw new Error("refused"); }) as unknown as typeof fetch;
    expect((await proxyTool(new Request(`http://proxy/gs/${key}/`), tools, TOKEN, down)).status).toBe(502);
  });
});
