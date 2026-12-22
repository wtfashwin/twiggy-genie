import { normalize } from "./text";

/** Longest key stored per word start. Typeahead prefixes are short, so deeper nodes would only cost memory. */
const MAX_KEY_CHARS = 24;

interface Node {
  children: Map<string, Node>;
  /** Item indexes best first (rank, then input order), at most `topK`. */
  top: number[];
}

export interface Trie<T> {
  /** Up to `limit` best items whose label has a word starting with `prefix`; one entry per item. */
  complete(prefix: string, limit: number): T[];
}

/**
 * A prefix index over labels. Each item is stored under every word start of its label ("Paneer Butter Masala"
 * is found by "mas" and by "butter m"), and each node keeps its `topK` best items, so a lookup walks the prefix
 * and reads the list: O(prefix length + K), never the whole subtree. Higher `rank` wins.
 */
export function buildTrie<T>(items: readonly T[], labelOf: (item: T) => string, rankOf: (item: T) => number, topK = 10): Trie<T> {
  const root: Node = { children: new Map(), top: [] };
  const ranks = items.map(rankOf);
  const better = (a: number, b: number) => ranks[a]! - ranks[b]! || b - a; // positive: a ranks before b
  items.forEach((item, index) => {
    const ws = normalize(labelOf(item)).split(" ").filter(Boolean);
    for (let w = 0; w < ws.length; w++) {
      const key = ws.slice(w).join(" ").slice(0, MAX_KEY_CHARS);
      let node = root;
      for (const ch of key) {
        let next = node.children.get(ch);
        if (!next) node.children.set(ch, (next = { children: new Map(), top: [] }));
        node = next;
        if (node.top.includes(index)) continue; // another word of the same label already put it here
        const at = node.top.findIndex((other) => better(index, other) > 0);
        if (at === -1) node.top.push(index);
        else node.top.splice(at, 0, index);
        if (node.top.length > topK) node.top.pop();
      }
    }
  });
  return {
    complete(prefix, limit) {
      const full = normalize(prefix);
      if (full.length < 2) return [];
      let node: Node | undefined = root;
      for (const ch of full.slice(0, MAX_KEY_CHARS)) {
        node = node.children.get(ch);
        if (!node) return [];
      }
      const found = node.top.map((i) => items[i]!);
      // Keys stop at MAX_KEY_CHARS, so a longer prefix is checked against the label: it must start a word there.
      const fits = full.length <= MAX_KEY_CHARS ? found : found.filter((item) => ` ${normalize(labelOf(item))}`.includes(` ${full}`));
      return fits.slice(0, limit);
    },
  };
}
