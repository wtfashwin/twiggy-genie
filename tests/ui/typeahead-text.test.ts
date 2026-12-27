import { describe, expect, it } from "vitest";

import type { IndexEntry } from "@/core/search-index";
import { buildTypeahead, detail, insertText, MAX_SUGGESTIONS, rank, replaceFragment, trailingFragments } from "@/components/chat/typeahead";
import { inr } from "@/components/ui";

const dish: Extract<IndexEntry, { kind: "dish" }> = { kind: "dish", id: "d1", label: "Masala Dosa", restaurant: "Udupi House", price: 120, rating: 4.4, eta: 25 };
const restaurant: Extract<IndexEntry, { kind: "restaurant" }> = { kind: "restaurant", id: "r1", label: "Udupi House", rating: 4.1 };
const cuisine: IndexEntry = { kind: "cuisine", id: "south", label: "South Indian" };

describe("what a suggestion inserts and shows", () => {
  it("a dish is inserted with its restaurant, anything else by its label", () => {
    expect(insertText(dish)).toContain(dish.label);
    expect(insertText(dish)).toContain(dish.restaurant);
    expect(insertText(restaurant)).toBe(restaurant.label);
    expect(insertText(cuisine)).toBe(cuisine.label);
  });

  it("the muted line carries the facts that belong to that kind of entry", () => {
    const d = detail(dish);
    for (const fact of [dish.restaurant, inr(dish.price), String(dish.rating), String(dish.eta)]) expect(d).toContain(fact);
    const r = detail(restaurant);
    expect(r).toContain(String(restaurant.rating));
    expect(r).not.toContain(restaurant.label);
    expect(detail(cuisine)).not.toBe(r);
    expect(detail(cuisine)).not.toContain(cuisine.label);
  });
});

describe("typeahead ranking and matching", () => {
  it("ranks cuisines first and then a higher rating, and a cheaper dish above a dearer one of the same rating", () => {
    expect(rank(cuisine)).toBeGreaterThan(rank(dish));
    expect(rank(cuisine)).toBeGreaterThan(rank(restaurant));
    expect(rank({ ...dish, rating: 4.5 })).toBeGreaterThan(rank(dish));
    expect(rank({ ...dish, price: dish.price - 1 })).toBeGreaterThan(rank(dish));
    expect(rank({ ...dish, rating: dish.rating + 0.1, price: 100000 })).toBeGreaterThan(rank(dish));
  });

  it("a trailing fragment is the last words, longest first, and not tiny ones", () => {
    const input = "I want masala do";
    const fragments = trailingFragments(input);
    expect(fragments.map((f) => f.text)).toEqual(["want masala do", "masala do", "do"]);
    for (const f of fragments) expect(input.slice(f.start)).toBe(f.text);
    expect(trailingFragments("")).toEqual([]);
    expect(trailingFragments("masala ")).toEqual([]);
    expect(trailingFragments("a")).toEqual([]);
  });

  it("replaces only the fragment and keeps what came before", () => {
    const input = "get me masa";
    const fragment = trailingFragments(input)[0]!;
    expect(replaceFragment(input, fragment, "Masala Dosa")).toBe(`${input.slice(0, fragment.start)}Masala Dosa`);
  });

  it("offers matches for the longest fragment that has any, up to the limit, and nothing when none match", () => {
    const entries: IndexEntry[] = Array.from({ length: MAX_SUGGESTIONS + 3 }, (_, i) => ({ kind: "restaurant", id: `r${i}`, label: `Biryani Place ${i}`, rating: 3 + i / 100 }));
    const complete = buildTypeahead(entries);
    const hit = complete("please biryani pl")!;
    expect(hit.entries).toHaveLength(MAX_SUGGESTIONS);
    expect(hit.fragment.text).toBe("biryani pl");
    expect(complete("zzzz biryani")!.fragment.text).toBe("biryani");
    expect(complete("qqqq")).toBeUndefined();
    expect(complete("")).toBeUndefined();
  });
});
