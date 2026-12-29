import type { FeatureView } from "../src/types";

export const ORBIT: { size: number; sun: number; inner: number; outer: number; comets: number; limb: number; names: number };

export interface Point {
  x: number;
  y: number;
}
/** A point that knows its angle and how far out it orbits. */
export interface Placed extends Point {
  angle: number;
  orbit: number;
}
export interface Ring {
  wave: number;
  r: number;
  count: number;
  points?: number;
}
export interface Sector {
  group: string;
  from: number;
  to: number;
  mid: number;
  count: number;
}
export interface Planet {
  wave: number;
  /** Its ring's radius. */
  orbit: number;
  angle: number;
  /** Its own radius. */
  r: number;
}
export interface Comet {
  orbit: number;
  angle: number;
  /** The tickets it holds up. */
  targets: string[];
  open: boolean;
}
export interface OrbitEdge {
  from: string;
  to: string;
  critical: boolean;
  heaviest: boolean;
  outside: boolean;
  fed: boolean;
  holding: boolean;
}
export interface Orbit {
  size: number;
  sun: number;
  rings: Ring[];
  sectors: Sector[];
  planets: Record<string, Planet>;
  comets: Record<string, Comet>;
  edges: OrbitEdge[];
  /** The critical path's keys, outermost first. */
  spiral: string[];
}

export function orbit(view: FeatureView): Orbit;
export function polar(r: number, angle: number): Point;
export function planetRadius(size: number | undefined, largest: number, bounds?: { min?: number; max?: number }): number;
export function roman(n: number): string;
export function turn(wave: number, ms: number): number;
export function where(laid: Orbit, key: string, ms?: number): Placed | null;
export function link(p: Point, q: Point): string;
export function spiral(points: Placed[], sun?: number): string;
export function bearing(from: Point, to: Point): number;
export function wedge(from: number, to: number, inner: number, outer: number): string;
export function arc(from: number, to: number, r: number, flip?: boolean): string;

export interface Box { x0: number; x1: number; y0: number; y1: number }
/** A planet or comet whose name wants placing, in pixels on screen. */
export interface NamedBody {
  key: string;
  x: number;
  edge: number;
  below: boolean;
  box: Box;
  /** How wide its key, its title and the rest are: 0 for a line it hasn't got. */
  widths: [number, number, number];
  heights: [number, number, number];
  rank: number;
  r: number;
  lit?: "name" | "key";
}
export const NAME: { key: number; title: number; extra: number; gap: number; air: number };
export function nameTall(heights: number[], lines: number): number;
export function fitNames(bodies: NamedBody[], detail: "keys" | "titles" | "more", titles?: boolean): Map<string, { lines: number; squeezed: boolean }>;
