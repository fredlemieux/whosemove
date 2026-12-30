// A made-up factory the size of a big real one: 70 tickets in 19 waves and 13 groups. Its first eight waves are busy
// and the rest tail off to a ticket or two each. Nothing in it comes from a real board.
import { buildFactory } from "./build-factory";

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

export const BIG_GRAPH = buildFactory({ name: BIG, project: "HBR", perWave: PER_WAVE, groups: GROUPS });
