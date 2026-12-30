// A made-up factory that is deep as well as long: 191 tickets in 21 waves and 10 groups, most of which run for many
// waves, so their lanes stack. A laptop's window is too short for it before it is too narrow. Nothing in it comes
// from a real board.
import { buildFactory } from "./big-factory";

export const DEEP = "Tidal barrage";
export const DEEP_HASH = "#factory=Tidal%20barrage";
export const DEEP_WAVES = 21;

export const DEEP_GRAPH = buildFactory({
  name: DEEP,
  project: "TDL",
  perWave: [7, 9, 11, 12, 13, 13, 13, 13, 12, 12, 11, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2],
  groups: [
    ["Geology", 1, 9], ["Cofferdam", 1, 12], ["Caissons", 1, 16], ["Access road", 1, 21], ["Turbine hall", 2, 19], ["Sluice gates", 2, 17],
    ["Ship lock", 3, 20], ["Fish pass", 4, 15], ["Grid link", 4, 18], ["Control room", 5, 21],
  ],
});
