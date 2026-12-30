import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble, collect, collectInputs, EVERYTHING, type Inputs, PORTS_ONLY } from "../src/collect";
import { type Config, parseConfig } from "../src/config";
import type { FeatureView, Snapshot } from "../src/types";

/** A feature whose command prints whatever is in its file, so a test can change what it prints between reads. */
function factory(name: string, dir: string, printed: string, over: Record<string, unknown> = {}) {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, printed);
  return { cfg: { name, adapter: "command", run: `cat '${file}'`, ...over }, print: (next: string) => writeFileSync(file, next) };
}

const graph = (...keys: string[]) => JSON.stringify({ tickets: keys.map((key) => ({ key, title: key })), links: [] });
const keysOf = (inputs: Inputs, name: string) => inputs.features[name]?.graph?.tickets.map((t) => t.key);

describe("collecting features", () => {
  let dir: string;
  let checkout: ReturnType<typeof factory>;
  let search: ReturnType<typeof factory>;
  let cfg: Config;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-factories-"));
    checkout = factory("Checkout v2", dir, graph("CHK-1"));
    search = factory("Search revamp", dir, graph("SRCH-1"));
    cfg = parseConfig({ worktrees: { adapter: "command", run: "echo []" }, codeHost: { adapter: "none" }, features: [checkout.cfg, search.cfg] });
  });

  describe("a full read", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      inputs = await collectInputs(cfg);
    });

    test("reads every feature", () => {
      expect([keysOf(inputs, "Checkout v2"), keysOf(inputs, "Search revamp")]).toEqual([["CHK-1"], ["SRCH-1"]]);
    });

    test("records no error for a feature that answered", () => {
      expect(inputs.features["Checkout v2"]?.error).toBeUndefined();
    });

    test("names each graph after its feature", () => {
      expect(inputs.features["Checkout v2"]?.graph?.name).toBe("Checkout v2");
    });
  });

  describe("reading one feature by name", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      const first = await collectInputs(cfg);
      checkout.print(graph("CHK-1", "CHK-2"));
      search.print(graph("SRCH-1", "SRCH-2"));
      inputs = await collectInputs(cfg, { ports: [], features: ["Checkout v2"] }, first);
    });

    test("reads that feature again", () => {
      expect(keysOf(inputs, "Checkout v2")).toEqual(["CHK-1", "CHK-2"]);
    });

    test("keeps the other features from the read before", () => {
      expect(keysOf(inputs, "Search revamp")).toEqual(["SRCH-1"]);
    });
  });

  describe("a read of every port and no feature", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      const first = await collectInputs(cfg);
      checkout.print(graph("CHK-1", "CHK-2"));
      inputs = await collectInputs(cfg, PORTS_ONLY, first);
    });

    test("reads no feature", () => {
      expect(keysOf(inputs, "Checkout v2")).toEqual(["CHK-1"]);
    });
  });

  describe("a read of the other ports only", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      const first = await collectInputs(cfg);
      checkout.print(graph("CHK-1", "CHK-2"));
      inputs = await collectInputs(cfg, { ports: ["sessions"], features: "none" }, first);
    });

    test("reads no feature", () => {
      expect(keysOf(inputs, "Checkout v2")).toEqual(["CHK-1"]);
    });
  });

  describe("a feature that fails after answering once", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      const first = await collectInputs(cfg);
      checkout.print("not json");
      inputs = await collectInputs(cfg, { ports: [], features: ["Checkout v2"] }, first);
    });

    test("keeps the graph it read last", () => {
      expect(keysOf(inputs, "Checkout v2")).toEqual(["CHK-1"]);
    });

    test("records why it failed, and that it shows the last read that worked", () => {
      expect(inputs.features["Checkout v2"]?.error).toBe("Couldn't read it (command): command printed non-JSON output: not json; showing the last read that worked");
    });
  });

  describe("a feature on an adapter that can't read one", () => {
    test("records that as its error", async () => {
      const none = parseConfig({ codeHost: { adapter: "none" }, features: [{ name: "Checkout v2", adapter: "none" }] });
      const inputs = await collectInputs(none, { ports: [], features: "all" });
      expect(inputs.features["Checkout v2"]?.error).toBe(`Couldn't read it (none): the "none" adapter can't read a factory`);
    });
  });
});

describe("assembling features into the snapshot", () => {
  let dir: string;
  let views: FeatureView[];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "work-factories-"));
    const ok = factory("Checkout v2", dir, graph("CHK-1"), { stations: [{ name: "Verify" }] });
    const broken = factory("Search revamp", dir, "not json");
    const cfg = parseConfig({ worktrees: { adapter: "command", run: "echo []" }, codeHost: { adapter: "none" }, features: [ok.cfg, broken.cfg] });
    views = assemble(cfg, await collectInputs(cfg, { ports: [], features: "all" })).features;
  });

  test("lays out each feature read", () => {
    expect(views[0]?.cards.map((c) => c.key)).toEqual(["CHK-1"]);
  });

  test("gives each feature its own stations", () => {
    expect(views[0]?.stations.map((s) => s.name)).toEqual(["Verify"]);
  });

  describe("a feature whose first read failed", () => {
    test("still appears by name", () => {
      expect(views.map((v) => v.name)).toEqual(["Checkout v2", "Search revamp"]);
    });

    test("is empty", () => {
      expect(views[1]?.cards).toEqual([]);
    });

    test("carries the error in its warnings", () => {
      expect(views[1]?.warnings).toEqual(["Couldn't read it (command): command printed non-JSON output: not json"]);
    });
  });

  describe("a feature not read yet", () => {
    let view: FeatureView | undefined;
    beforeEach(async () => {
      const cfg = parseConfig({ codeHost: { adapter: "none" }, features: [{ name: "Checkout v2", adapter: "command", run: "true" }] });
      view = assemble(cfg, await collectInputs(cfg, { ports: ["codeHost"], features: "none" })).features[0];
    });

    test("still appears by name", () => {
      expect(view?.name).toBe("Checkout v2");
    });

    test("is empty", () => {
      expect(view?.cards).toEqual([]);
    });

    test("says it hasn't been read yet", () => {
      expect(view?.warnings).toEqual(["Not read yet"]);
    });
  });
});

describe("collect, by default", () => {
  let views: FeatureView[];
  beforeEach(async () => {
    const dir = mkdtempSync(join(tmpdir(), "work-features-"));
    const checkout = factory("Checkout v2", dir, graph("CHK-1"));
    const cfg = parseConfig({ worktrees: { adapter: "command", run: "echo []" }, codeHost: { adapter: "none" }, features: [checkout.cfg] });
    views = (await collect(cfg)).features;
  });

  test("reads no feature, since next and board don't show them", () => {
    expect(views.map((v) => [v.name, v.cards.length, v.warnings])).toEqual([["Checkout v2", 0, ["Not read yet"]]]);
  });
});

describe("work status --json, the agents' read", () => {
  const CLI = join(import.meta.dir, "../src/cli.ts");
  let dir: string;
  let checkout: ReturnType<typeof factory>;

  /** Runs the real CLI on this test's own config and cache, never the user's. */
  const work = (...args: string[]) => {
    const env = { ...process.env, WORK_CONFIG: join(dir, "config.json"), WORK_CACHE: join(dir, "status.json") };
    const run = Bun.spawnSync(["bun", CLI, ...args], { env });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString();
  };
  const status = (...args: string[]) => (JSON.parse(work("status", "--json", ...args)) as Snapshot).features[0]!;
  const cardKeys = (view: FeatureView) => view.cards.map((c) => c.key);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-status-"));
    checkout = factory("Checkout v2", dir, graph("CHK-1"));
    const cfg = { worktrees: { adapter: "command", run: "echo []" }, codeHost: { adapter: "none" }, updateCheck: false, features: [checkout.cfg] };
    writeFileSync(join(dir, "config.json"), JSON.stringify(cfg));
  });

  describe("with a cold cache", () => {
    test("reads the factories", () => {
      expect(cardKeys(status())).toEqual(["CHK-1"]);
    });
  });

  describe("after work next cached a read without the factories", () => {
    beforeEach(() => {
      work("next");
    });

    test("reads the factories anyway", () => {
      expect(cardKeys(status())).toEqual(["CHK-1"]);
    });
  });

  describe("with a warm cache of its own", () => {
    beforeEach(() => {
      status();
      checkout.print(graph("CHK-1", "CHK-2"));
    });

    test("shows the factories it cached", () => {
      expect(cardKeys(status())).toEqual(["CHK-1"]);
    });

    test("reads them again with --refresh", () => {
      expect(cardKeys(status("--refresh"))).toEqual(["CHK-1", "CHK-2"]);
    });
  });

  describe("work next, by contrast", () => {
    beforeEach(() => {
      work("next");
    });

    test("caches no factory read", () => {
      const cached = JSON.parse(readFileSync(join(dir, "status.json"), "utf-8")) as Snapshot;
      expect(cached.features[0]?.warnings).toEqual(["Not read yet"]);
    });
  });
});

describe("reading a jira feature again", () => {
  const realFetch = globalThis.fetch;
  let fieldLookups: number;

  beforeEach(async () => {
    fieldLookups = 0;
    process.env.WORK_TEST_JIRA_EMAIL = "a@b";
    process.env.WORK_TEST_JIRA_TOKEN = "t";
    globalThis.fetch = (async (input: string) => {
      const path = new URL(input).pathname;
      if (path === "/rest/api/3/field") return fieldLookups++, Response.json([]);
      return Response.json({ issues: [], isLast: true });
    }) as unknown as typeof fetch;
    const cfg = parseConfig({
      codeHost: { adapter: "none" },
      features: [{ name: "Checkout v2", adapter: "jira", jql: "parent = CHK-100", baseUrl: "https://acme.atlassian.net", env: { email: "WORK_TEST_JIRA_EMAIL", token: "WORK_TEST_JIRA_TOKEN" } }],
    });
    const first = await collectInputs(cfg, { ports: [], features: "all" });
    await collectInputs(cfg, { ports: [], features: "all" }, first);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.WORK_TEST_JIRA_EMAIL;
    delete process.env.WORK_TEST_JIRA_TOKEN;
  });

  test("reuses its adapter, so the site's fields are looked up once", () => {
    expect(fieldLookups).toBe(1);
  });
});

describe("collecting past sessions", () => {
  let dir: string;
  let cfg: Config;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "work-history-"));
    const projects = join(dir, "projects");
    mkdirSync(join(projects, "-w-app"), { recursive: true });
    const lines = [
      { type: "queue-operation", timestamp: "2026-11-30T09:00:00.000Z", sessionId: "past-1" },
      { type: "user", gitBranch: "CHK-1-form", timestamp: "2026-11-30T09:01:00.000Z", sessionId: "past-1" },
    ];
    writeFileSync(join(projects, "-w-app", "past-1.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    const checkout = factory("Checkout v2", dir, graph("CHK-1", "CHK-2"));
    cfg = parseConfig({
      worktrees: { adapter: "command", run: "echo []" }, codeHost: { adapter: "none" }, features: [checkout.cfg],
      history: { adapter: "claude-transcripts", dirs: [projects], index: join(dir, "history.json") },
    });
  });

  describe("with a factory read", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      inputs = await collectInputs(cfg);
    });

    test("reads them too", () => {
      expect(inputs.history.map((s) => s.sessionId)).toEqual(["past-1"]);
    });

    test("lists one on the ticket it worked on", () => {
      expect(assemble(cfg, inputs).features[0]!.cards.find((c) => c.key === "CHK-1")!.pastSessions.map((s) => s.id)).toEqual(["past-1"]);
    });

    test("lists none on a ticket it didn't work on", () => {
      expect(assemble(cfg, inputs).features[0]!.cards.find((c) => c.key === "CHK-2")!.pastSessions).toEqual([]);
    });
  });

  describe("with a factory read that doesn't wait for them", () => {
    let first: Inputs;
    beforeEach(async () => {
      first = await collectInputs(cfg, EVERYTHING, undefined, { waitForHistory: false });
      await collectInputs(cfg, { ports: [], features: "all" }); // waits for the read the first one started
    });

    test("has them on a later read of anything, once read", async () => {
      expect((await collectInputs(cfg, { ports: [], features: "none" }, first)).history.map((s) => s.sessionId)).toEqual(["past-1"]);
    });
  });

  describe("with a history adapter that can't read", () => {
    beforeEach(() => {
      cfg = { ...cfg, history: { adapter: "claude-transcripts", maxAgeDays: 0 } };
    });

    test("says why under the list", async () => {
      expect(assemble(cfg, await collectInputs(cfg)).errors).toEqual([expect.stringContaining("history (claude-transcripts): \"maxAgeDays\"")]);
    });
  });

  describe("with no factory read", () => {
    test("doesn't read them, since only a factory's tickets show them", async () => {
      expect((await collectInputs(cfg, PORTS_ONLY)).history).toEqual([]);
    });
  });
});
