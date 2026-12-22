import type { IndexEntry } from "@/core/search-index";
import { buildTrie } from "@/core/trie";
import { normalize } from "@/core/text";

import { inr } from "@/components/ui";

export const MAX_SUGGESTIONS = 6;
const MAX_WORDS = 3;
const MIN_CHARS = 2;

export interface Fragment {
  /** Offset in the input where the fragment starts. */
  start: number;
  text: string;
}

/** The trailing 3, 2 then 1 words of the input, longest first, each at least 2 characters. None when the input ends in a space. */
export function trailingFragments(input: string): Fragment[] {
  if (!input || /\s$/.test(input)) return [];
  const starts = [...input.matchAll(/\S+/g)].map((m) => m.index!);
  const out: Fragment[] = [];
  for (let n = Math.min(MAX_WORDS, starts.length); n >= 1; n--) {
    const start = starts[starts.length - n]!;
    const text = input.slice(start);
    if (normalize(text).length >= MIN_CHARS) out.push({ start, text });
  }
  return out;
}

/** Swap the fragment for the chosen text. */
export function replaceFragment(input: string, fragment: Fragment, replacement: string): string {
  return input.slice(0, fragment.start) + replacement;
}

/** What goes into the box: a dish is named with its restaurant, because the same dish is sold in several. */
export function insertText(entry: IndexEntry): string {
  return entry.kind === "dish" ? `${entry.label} from ${entry.restaurant}` : entry.label;
}

/** The muted line under a suggestion. */
export function detail(entry: IndexEntry): string {
  if (entry.kind === "dish") return `${entry.restaurant} · ${inr(entry.price)} · ★ ${entry.rating} · ${entry.eta} min`;
  return entry.kind === "restaurant" ? `Restaurant · ★ ${entry.rating}` : "Cuisine";
}

export interface Match {
  fragment: Fragment;
  entries: IndexEntry[];
}

/** Cuisines first, then restaurants and dishes by rating (dishes also cheaper first). The rating step (0.1) must outweigh any price, so scale by 1e6. */
export const rank = (e: IndexEntry) => (e.kind === "cuisine" ? 1e9 : e.rating * 1e6 - (e.kind === "dish" ? e.price : 0));

export function buildTypeahead(entries: readonly IndexEntry[]) {
  const trie = buildTrie(entries, (e) => e.label, rank);
  return (input: string): Match | undefined => {
    for (const fragment of trailingFragments(input)) {
      const found = trie.complete(fragment.text, MAX_SUGGESTIONS);
      if (found.length > 0) return { fragment, entries: found };
    }
    return undefined;
  };
}
