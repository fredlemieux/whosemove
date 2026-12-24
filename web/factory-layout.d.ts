import type { FeatureView } from "../src/types";

export interface CardSize {
  width: number;
  height: number;
  pitch: number;
  column: number;
  outsideWidth: number;
}
export const CARD_SIZE: CardSize;
export const ZOOM: { titlesMin: number; startMax: number; keysMax: number; floor: number; most: number; keysBelow: number; moreFrom: number };
export function startScale(stageWidth: number, pictureWidth: number, titles: boolean): { start: number; whole: number };
export function pinchRange(stageWidth: number, pictureWidth: number, titles: boolean): { min: number; max: number };
export function detailAt(scale: number): "keys" | "titles" | "more";
export function insideAt(scale: number): number;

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
  size: CardSize;
  columns: { wave: number; x: number; count: number; points?: number }[];
  outsideColumn: { x: number; width: number } | null;
  lanes: { group: string; top: number; height: number; count: number }[];
  nodes: Record<string, Box & { outside: boolean }>;
  edges: LaidEdge[];
}

export function groupsOf(view: FeatureView): string[];
export function layout(view: FeatureView): Laid;
export function walk(view: FeatureView, key: string): { up: Set<string>; down: Set<string> };
export function frame(laid: Laid, keys: string[]): Box | null;
