// How "Jump to…" ranks what it finds. Pure: it takes text and touches no page, so the tests import it as it is.
// A match at the start beats one at the start of a word, which beats one inside a word, which beats letters that
// only come in order ("rcpt" in "Receipt"). A key counts for a little more than a title.

const SCORE = { whole: 100, start: 80, word: 60, inside: 40, scattered: 20 };
const KEY_BONUS = 10;

const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

/** Where `q` (lower case) starts a word in `t` (lower case), or -1. */
function wordStart(t, q) {
  for (let i = t.indexOf(q, 1); i > 0; i = t.indexOf(q, i + 1)) if (!/[a-z0-9]/.test(t[i - 1])) return i;
  return -1;
}

/**
 * How well one word of a query matches `text`, and which of its characters matched: null when it doesn't. Scattered
 * letters only count while they stay close together, so a long title doesn't match everything.
 */
export function matchText(query, text) {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q || !t) return null;
  const at = t.indexOf(q);
  if (at === 0) return { score: q.length === t.length ? SCORE.whole : SCORE.start, at: range(0, q.length) };
  if (at > 0) {
    const word = wordStart(t, q);
    return word > 0 ? { score: SCORE.word, at: range(word, word + q.length) } : { score: SCORE.inside, at: range(at, at + q.length) };
  }
  const hits = [];
  let from = 0;
  for (const ch of q) {
    const i = t.indexOf(ch, from);
    if (i < 0) return null;
    hits.push(i);
    from = i + 1;
  }
  const gaps = hits[hits.length - 1] - hits[0] + 1 - q.length;
  if (gaps > q.length * 2 + 2) return null;
  return { score: Math.max(1, SCORE.scattered - gaps), at: hits };
}

/**
 * The entries that match every word of `query`, best first, each with the characters to mark in its key and label.
 * An entry is `{ key?, label, also? }`: `also` is more text it can be found by that isn't shown. Ties keep their order.
 */
export function rank(query, entries) {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return entries.map((entry) => ({ entry, score: 0, marks: { key: [], label: [] } }));
  const found = [];
  entries.forEach((entry, order) => {
    let score = 0;
    const marks = { key: new Set(), label: new Set() };
    for (const word of words) {
      const onKey = entry.key ? matchText(word, entry.key) : null;
      const onLabel = matchText(word, entry.label);
      const onAlso = entry.also ? matchText(word, entry.also) : null;
      const best = Math.max(onKey ? onKey.score + KEY_BONUS : 0, onLabel?.score ?? 0, onAlso?.score ?? 0);
      if (!best) return;
      score += best;
      onKey?.at.forEach((i) => marks.key.add(i));
      onLabel?.at.forEach((i) => marks.label.add(i));
    }
    found.push({ entry, score, order, marks: { key: [...marks.key].sort((a, b) => a - b), label: [...marks.label].sort((a, b) => a - b) } });
  });
  return found.sort((a, b) => b.score - a.score || a.order - b.order).map(({ entry, score, marks }) => ({ entry, score, marks }));
}
