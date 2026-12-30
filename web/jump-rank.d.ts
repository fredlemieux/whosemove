export interface Match {
  score: number;
  /** The characters of the text that matched, by index. */
  at: number[];
}
export function matchText(query: string, text: string): Match | null;

export interface Rankable {
  key?: string;
  label: string;
  also?: string;
}
export interface Ranked<T extends Rankable> {
  entry: T;
  score: number;
  marks: { key: number[]; label: number[] };
}
export function rank<T extends Rankable>(query: string, entries: T[]): Ranked<T>[];
