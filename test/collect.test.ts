import { beforeEach, describe, expect, test } from "bun:test";
import { assemble, collectInputs, type Inputs } from "../src/collect";
import { parseConfig } from "../src/config";

const config = (run: string) =>
  parseConfig({ worktrees: { adapter: "command", run: "echo []" }, codeHost: { adapter: "none" }, features: [{ name: "Push", adapter: "command", run }] });
const FEATURE = `echo '{"tickets":[{"key":"A-1","title":"One"}],"links":[]}'`;

describe("collectInputs for features", () => {
  describe("when the feature's source answers", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      inputs = await collectInputs(config(FEATURE), ["features"]);
    });

    test("collects its graph", () => {
      expect(inputs.features.map((g) => g.tickets.length)).toEqual([1]);
    });

    test("records no error", () => {
      expect(inputs.errors.features).toEqual([]);
    });
  });

  describe("when the feature's source fails after answering once", () => {
    let inputs: Inputs;
    beforeEach(async () => {
      const first = await collectInputs(config(FEATURE), ["features"]);
      inputs = await collectInputs(config("exit 3"), ["features"], first);
    });

    test("keeps the graph it collected last", () => {
      expect(inputs.features.map((g) => g.name)).toEqual(["Push"]);
    });

    test("records the failure under the feature's name", () => {
      expect(inputs.errors.features?.[0]).toStartWith("features (Push: command):");
    });
  });
});

describe("assemble", () => {
  test("lays each collected feature out in the snapshot", async () => {
    const cfg = config(FEATURE);
    const snap = assemble(cfg, await collectInputs(cfg, ["features"]));
    expect(snap.features?.map((f) => f.cards.map((c) => c.state))).toEqual([["ready"]]);
  });
});
