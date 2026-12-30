// Builds a made-up factory from its shape, for the fixtures beside it. Nothing it makes comes from a real board.
import type { FeatureGraph, FeatureTicket } from "../../src/types";

/** What a made-up factory is built from: how many tickets each wave has, and each group with the waves it has tickets in. */
export interface FactoryShape {
  name: string;
  /** The project its keys are in: HBR gives HBR-101, HBR-102 and so on. */
  project: string;
  perWave: number[];
  groups: [name: string, first: number, last: number][];
}

/** A factory of that shape: each wave's tickets go round its groups, and each waits on one in the wave before. */
export function buildFactory({ name, project, perWave, groups: all }: FactoryShape): FeatureGraph {
  const key = (n: number) => `${project}-${100 + n}`;
  const tickets: FeatureTicket[] = [];
  const links: FeatureGraph["links"] = [];
  let before: string[] = [];
  perWave.forEach((count, at) => {
    const wave = at + 1;
    const groups = all.filter(([, first, last]) => first <= wave && wave <= last);
    const here = Array.from({ length: count }, (_, i) => {
      const k = key(tickets.length + 1);
      const group = groups[i % groups.length]![0];
      const done = wave === 1 || (wave === 2 && i < 3);
      tickets.push({
        key: k, title: `${group}: step ${wave}.${i + 1}`, status: done ? "Done" : "To Do", statusCategory: done ? "done" : "new",
        url: `https://tracker.test/browse/${k}`, group, size: (i % 4) + 1,
      });
      if (before.length) links.push({ blocker: before[i % before.length]!, blocked: k });
      return k;
    });
    before = here;
  });
  return { name, tickets, links };
}
