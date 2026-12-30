import type { FeatureView } from "../src/types";

export interface CardSize {
  width: number;
  height: number;
  pitch: number;
  column: number;
  outsideWidth: number;
}
export const CARD_SIZE: CardSize;
export const ZOOM: { titlesMin: number; startMax: number; keysMax: number; floor: number; most: number; farBelow: number; keysBelow: number; moreFrom: number };
export interface Extent {
  width: number;
  height: number;
}
export function startScale(stage: Extent, picture: Extent, titles: boolean, insisted?: boolean): { start: number; whole: number; titles: boolean };
export function pinchRange(stage: Extent, picture: Extent, titles: boolean, insisted?: boolean): { min: number; max: number };
export function detailAt(scale: number): "far" | "keys" | "titles" | "more";
export function insideAt(scale: number): number;
export function labelAt(scale: number): number;
export function keyPad(scale: number): number;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface LaidEdge {
  from: string;
  to: string;
  /** An SVG path from the blocker's right edge to the blocked ticket's left. */
  d: string;
  critical: boolean;
  heaviest: boolean;
  outside: boolean;
  fed: boolean;
  holding: boolean;
}
export interface Laid {
  width: number;
  height: number;
  /** The picture's size with its waves at their own spacing: what the camera fits to the stage. */
  natural: Extent;
  size: CardSize;
  /** How far apart the waves are in this picture: `size.column`, or more where a wide stage spread them. */
  column: number;
  columns: { wave: number; x: number; count: number; points?: number }[];
  outsideColumn: { x: number; width: number } | null;
  lanes: { group: string; top: number; height: number; count: number; x: number; width: number }[];
  nodes: Record<string, Box & { outside: boolean }>;
  edges: LaidEdge[];
}

export function groupsOf(view: FeatureView): string[];
export function spreadColumn(stageWidth: number, laid: Laid, scale: number): number;
export function layout(view: FeatureView, spacing?: { column?: number }): Laid;
export function walk(view: FeatureView, key: string): { up: Set<string>; down: Set<string> };
export function frame(laid: Laid, keys: string[]): Box | null;
