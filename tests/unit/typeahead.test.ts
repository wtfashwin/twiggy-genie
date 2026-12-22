import { beforeAll, describe, expect, it } from "vitest";

import { buildTypeahead, replaceFragment, trailingFragments } from "@/components/chat/typeahead";
import { catalogueFromDataset, type Catalogue } from "@/core/catalogue";
import { DEFAULT_RULES } from "@/core/rules";
import { buildSearchIndex, type IndexEntry } from "@/core/search-index";
import type { SearchUser } from "@/core/search";
import { loadDataset } from "@/server/dataset";

describe("trailing fragments", () => {
  it("offers the last 3, 2 then 1 words", () => {
    expect(trailingFragments("I want paneer butter mas").map((f) => f.text)).toEqual(["paneer butter mas", "butter mas", "mas"]);
  });
  it("skips fragments under two characters and input ending in a space", () => {
    expect(trailingFragments("p")).toEqual([]);
    expect(trailingFragments("pan ")).toEqual([]);
    expect(trailingFragments("")).toEqual([]);
    expect(trailingFragments("a b").map((f) => f.text)).toEqual(["a b"]);
  });
  it("replaces only the fragment", () => {
    const [longest] = trailingFragments("Order one paneer butter mas");
    expect(replaceFragment("Order one paneer butter mas", longest!, "Paneer Butter Masala from X")).toBe("Order one Paneer Butter Masala from X");
    const one = trailingFragments("hello pan").at(-1)!;
    expect(replaceFragment("hello pan", one, "Pancake")).toBe("hello Pancake");
  });
});

describe("typeahead over the search index", () => {
  let cat: Catalogue;
  beforeAll(async () => {
    const ds = await loadDataset();
    cat = catalogueFromDataset(ds.restaurants, ds.dishes);
  });
  const veg: SearchUser = { city: "Bengaluru", location: undefined as never, diet: "veg", allergens: ["peanut"], untracked: [] };

  it("never lists a dish the user may not order", () => {
    const user = { ...veg, location: cat.centroids.get("Bengaluru")! };
    const { entries } = buildSearchIndex(cat, user, DEFAULT_RULES);
    const dishes = entries.filter((e): e is Extract<IndexEntry, { kind: "dish" }> => e.kind === "dish");
    expect(dishes.length).toBeGreaterThan(0);
    for (const e of dishes) {
      const d = cat.dishes.get(e.id)!;
      expect(d.vegType).not.toBe("non-veg");
      expect(d.allergens).not.toContain("peanut");
    }
    const found = buildTypeahead(entries)("biry");
    expect(found?.entries.length).toBeGreaterThan(0);
  });
});
