import { describe, expect, it } from "vitest";

import { buildTrie } from "@/core/trie";

interface Item {
  label: string;
  rank: number;
}
const trie = (items: Item[], topK?: number) =>
  buildTrie(items, (i) => i.label, (i) => i.rank, topK);
const labels = (found: Item[]) => found.map((i) => i.label);

describe("trie", () => {
  const items: Item[] = [
    { label: "Paneer Butter Masala", rank: 4.2 },
    { label: "Masala Dosa", rank: 4.6 },
    { label: "Chicken Biryani", rank: 4.4 },
    { label: "Paneer Tikka", rank: 4.8 },
  ];

  it("finds an item by the start of any of its words", () => {
    expect(labels(trie(items).complete("mas", 10))).toEqual(["Masala Dosa", "Paneer Butter Masala"]);
    expect(labels(trie(items).complete("butter m", 10))).toEqual(["Paneer Butter Masala"]);
  });

  it("ranks higher first and keeps input order on a tie", () => {
    expect(labels(trie(items).complete("pa", 10))).toEqual(["Paneer Tikka", "Paneer Butter Masala"]);
    const tie = trie([{ label: "Aloo A", rank: 1 }, { label: "Aloo B", rank: 1 }]);
    expect(labels(tie.complete("al", 10))).toEqual(["Aloo A", "Aloo B"]);
  });

  it("returns an item once when several of its words match", () => {
    const found = trie([{ label: "Paneer Paneer Roll", rank: 1 }]).complete("pa", 10);
    expect(found).toHaveLength(1);
  });

  it("returns nothing for an empty or one-character prefix, or an unknown one", () => {
    expect(trie(items).complete("", 10)).toEqual([]);
    expect(trie(items).complete("p", 10)).toEqual([]);
    expect(trie(items).complete("zz", 10)).toEqual([]);
  });

  it("handles parentheses and the rupee sign in labels and prefixes", () => {
    const t = trie([{ label: "Thali (Veg) ₹199", rank: 1 }]);
    expect(labels(t.complete("veg", 10))).toEqual(["Thali (Veg) ₹199"]);
    expect(labels(t.complete("(ve", 10))).toEqual(["Thali (Veg) ₹199"]);
    expect(labels(t.complete("thali veg 19", 10))).toEqual(["Thali (Veg) ₹199"]);
  });

  it("honours the limit and keeps only the best K per prefix", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ label: `Roll ${i}`, rank: i }));
    expect(trie(many).complete("ro", 6)).toHaveLength(6);
    const found = trie(many, 3).complete("ro", 50);
    expect(found.map((i) => i.rank)).toEqual([29, 28, 27]);
  });

  it("checks a prefix longer than the stored keys against the whole label", () => {
    // Keys stop at 24 characters; both labels share those 24, so only the label can tell them apart.
    const t = trie([
      { label: "Paneer Butter Masala Large Combo", rank: 2 },
      { label: "Paneer Butter Masala Large Thali", rank: 1 },
    ]);
    expect(labels(t.complete("paneer butter masala large th", 6))).toEqual(["Paneer Butter Masala Large Thali"]);
    expect(labels(t.complete("paneer butter masala large x", 6))).toEqual([]);
  });
});
