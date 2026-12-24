import type { FeatureView } from "../src/types";

export interface CardSize {
  width: number;
  height: number;
  pitch: number;
  column: number;
  outsideWidth: number;
}
export const CARD_SIZES: { titles: CardSize; keys: CardSize };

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
export function layout(view: FeatureView, options?: { titles?: boolean }): Laid;
export function walk(view: FeatureView, key: string): { up: Set<string>; down: Set<string> };
export function frame(laid: Laid, keys: string[]): Box | null;
