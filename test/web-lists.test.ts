// web/app.js is a plain script, so it keeps its own copies of the line's states and of whose move a ticket can be.
// These read those copies out of the file and hold them to the engine's.
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { LINE_STATES } from "../src/features";
import type { MoveWho } from "../src/types";

/** Every MoveWho: the compiler rejects this once the type gains or loses one. */
const EVERY_WHO: Record<MoveWho, true> = { you: true, person: true, reviewers: true, agent: true, factory: true, upstream: true, outside: true };

let source: string;
/** The value app.js gives a top-level constant. */
function webConst(name: string): unknown {
  const literal = source.match(new RegExp(`^const ${name} = (.+);$`, "m"))?.[1];
  if (!literal) throw new Error(`web/app.js has no top-level const ${name}`);
  return new Function(`return ${literal}`)();
}

beforeAll(async () => {
  source = await Bun.file(join(import.meta.dir, "../web/app.js")).text();
});

describe("the dashboard's own lists", () => {
  describe("the line's states", () => {
    test("are the engine's states", () => {
      expect([...(webConst("LINE_STATES") as string[])].sort()).toEqual([...LINE_STATES].sort());
    });

    test("each have a label", () => {
      expect(Object.keys(webConst("LINE_LABEL") as object).sort()).toEqual([...LINE_STATES].sort());
    });
  });

  describe("whose move it can be", () => {
    test("is everyone the engine can name", () => {
      expect(Object.keys(webConst("MOVE_WHO") as object).sort()).toEqual(Object.keys(EVERY_WHO).sort());
    });
  });
});
