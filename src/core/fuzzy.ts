import { normalize } from "./text";

function bigrams(text: string): Map<string, number> {
  const s = ` ${text} `;
  const grams = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  return grams;
}

/** Dice coefficient over character bigrams, 0..1. */
export function dice(a: string, b: string): number {
  const ga = bigrams(a);
  const gb = bigrams(b);
  let overlap = 0;
  let total = 0;
  for (const [g, n] of ga) {
    overlap += Math.min(n, gb.get(g) ?? 0);
    total += n;
  }
  for (const n of gb.values()) total += n;
  // The padding in bigrams() gives every string at least one bigram, so total is never 0.
  return (2 * overlap) / total;
}

export interface NameCandidate<T> {
  item: T;
  score: number;
}

export interface NameResolution<T> {
  /** Set only when the query names exactly one item without ambiguity. */
  match?: T;
  /** Every item ranked by similarity, best first. */
  ranked: NameCandidate<T>[];
}

const FUZZY_MATCH = 0.85;
const FUZZY_MARGIN = 0.1;

/**
 * Resolves a free-text name ("dosa junction", "order from Chaat Hub 1") against known names.
 * A match needs the full name inside the query, or a fuzzy score that is high, clearly ahead of
 * the runner-up, and agrees on any numbers: "Spice Kitchen 7" never resolves to "Spice Kitchen 79".
 */
export function resolveName<T>(query: string, items: readonly T[], nameOf: (item: T) => string): NameResolution<T> {
  const q = normalize(query);
  if (!q) return { ranked: [] };
  const qNums: string[] = q.match(/\d+/g) ?? [];
  const scored = items.map((item) => {
    const n = normalize(nameOf(item));
    const contained = q === n || ` ${q} `.includes(` ${n} `);
    const nNums: string[] = n.match(/\d+/g) ?? [];
    return { item, score: contained ? 1 : dice(q, n), contained, numbersAgree: qNums.every((x) => nNums.includes(x)) };
  });
  scored.sort((a, b) => b.score - a.score);
  const ranked = scored.map(({ item, score }) => ({ item, score }));
  const contained = scored.filter((s) => s.contained);
  if (contained.length === 1) return { match: contained[0]!.item, ranked };
  const [a, b] = scored;
  if (contained.length === 0 && a && a.numbersAgree && a.score >= FUZZY_MATCH && (!b || a.score - b.score >= FUZZY_MARGIN)) {
    return { match: a.item, ranked };
  }
  return { ranked };
}
