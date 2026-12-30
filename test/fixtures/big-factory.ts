// A made-up factory the size of a big real one: 70 tickets in 19 waves and 13 groups. Its first eight waves are busy
// and the rest tail off to a ticket or two each. Nothing in it comes from a real board.
import type { FeatureGraph, FeatureTicket } from "../../src/types";

export const BIG = "Harbour rebuild";
export const BIG_HASH = "#factory=Harbour%20rebuild";
export const BIG_WAVES = 19;

/** How many tickets each wave has. */
const PER_WAVE = [9, 9, 8, 8, 7, 6, 5, 5, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1];
/** Each group and the waves it has tickets in: some are over early and some start late. */
const GROUPS: [name: string, first: number, last: number][] = [
  ["Survey", 1, 1], ["Dredging", 1, 2], ["Sea wall", 1, 3], ["Piling", 1, 4], ["Quay deck", 1, 6], ["Cranes", 1, 8], ["Rail spur", 2, 8],
  ["Lighting", 3, 8], ["Customs hall", 4, 8], ["Signage", 5, 8], ["Pilot station", 6, 12], ["Sea trials", 9, 14], ["Handover", 13, 19],
];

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

export const BIG_GRAPH = buildFactory({ name: BIG, project: "HBR", perWave: PER_WAVE, groups: GROUPS });
