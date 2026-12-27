import { describe, expect, it } from "vitest";

import { ALLERGENS } from "@/core/constants";
import { parseQuery } from "@/core/query";

const allergen = ALLERGENS[0];
const other = ALLERGENS[2];
const plain = (name: string) => name.replace("_", " ");

describe("softened and negated spice", () => {
  it.each(["less", "not", "non", "low", "no"])("reads '%s spicy' as mild and keeps both words out of the food", (softener) => {
    const q = parseQuery(`${softener} spicy noodles`);
    expect(q.spice).toBe("mild");
    expect(q.food).toEqual(["noodle"]);
  });

  it("reads a plain hot word as hot and a mild word as mild", () => {
    expect(parseQuery("spicy noodles").spice).toBe("hot");
    expect(parseQuery("mild noodles").spice).toBe("mild");
    expect(parseQuery("noodles").spice).toBeUndefined();
  });

  it("lets mild beat hot when both words appear", () => {
    expect(parseQuery("spicy but mild noodles").spice).toBe("mild");
  });

  it("ends a softener at the end of the text without reading past it", () => {
    const q = parseQuery("noodles less");
    expect(q.spice).toBeUndefined();
    expect(q.food).toContain("noodle");
  });
});

describe("vegetarian words", () => {
  it("sets veg for a vegetarian word", () => {
    expect(parseQuery("veg noodles").veg).toBe(true);
    expect(parseQuery("vegetarian noodles").veg).toBe(true);
  });

  it("treats 'non veg' in any spelling as a cuisine taste, not a veg filter", () => {
    for (const text of ["non veg noodles", "non-veg noodles", "nonveg noodles"]) {
      const q = parseQuery(text);
      expect(q.veg, text).toBeUndefined();
      expect(q.food, text).toEqual(["noodle"]);
    }
  });

  it("keeps a trailing 'non' as a plain word", () => {
    expect(parseQuery("noodles non").veg).toBeUndefined();
  });

  it("sets jain for a Jain request", () => {
    expect(parseQuery("jain noodles").jain).toBe(true);
    expect(parseQuery("noodles").jain).toBeUndefined();
  });
});

describe("sort words", () => {
  it("reads cheap, quick and best words as price, delivery time and rating", () => {
    expect(parseQuery("cheap noodles").sort).toBe("price");
    expect(parseQuery("quick noodles").sort).toBe("eta");
    expect(parseQuery("best noodles").sort).toBe("rating");
  });

  it("lets a price word win over a speed or rating word, and the first of those two win", () => {
    expect(parseQuery("quick best noodles").sort).toBe("eta");
    expect(parseQuery("best quick noodles").sort).toBe("rating");
    expect(parseQuery("quick cheap noodles").sort).toBe("price");
  });
});

describe("ruled-out foods", () => {
  it("reads 'X free' as ruling X out", () => {
    const q = parseQuery(`${plain(allergen)} free noodles`);
    expect(q.excludeAllergens).toContain(allergen);
    expect(q.food).toEqual(["noodle"]);
  });

  it("does not read a taste word before 'free' as an allergen", () => {
    const q = parseQuery("spicy free noodles");
    expect(q.excludeAllergens).toEqual([]);
    expect(q.excludeOther).toEqual([]);
  });

  it("reads every food in a list after a negator, through 'and' and 'or'", () => {
    const q = parseQuery(`without ${plain(allergen)} or ${plain(other)}`);
    expect(q.excludeAllergens).toEqual(expect.arrayContaining([allergen, other]));
    expect(q.food).toEqual([]);
    const mixed = parseQuery(`no onion and ${plain(other)}`);
    expect(mixed.excludeOther).toEqual(["onion"]);
    expect(mixed.excludeAllergens).toEqual([other]);
  });

  it("stops the list at a number, a stop word, a modifier or another negator", () => {
    const q = parseQuery(`no onion 2 ${plain(allergen)} noodles`);
    expect(q.excludeOther).toEqual(["onion"]);
    expect(q.food).toContain("noodle");
    expect(parseQuery(`no onion spicy ${plain(other)}`).spice).toBe("hot");
    expect(parseQuery(`no onion please ${plain(other)} soup`).excludeAllergens).toEqual([]);
    expect(parseQuery(`no onion without ${plain(other)}`).excludeAllergens).toContain(other);
  });

  it("reads at most four words after a negator", () => {
    const q = parseQuery("no onion garlic ginger celery mango soup");
    expect(q.excludeOther).toEqual(["celery", "garlic", "ginger", "onion"]);
    expect(q.food).toEqual(["mango", "soup"]);
  });
});

describe("words that are not food", () => {
  it("drops numbers, one-letter words and filler words", () => {
    const q = parseQuery("i want 2 x noodles please");
    expect(q.food).toEqual(["noodle"]);
  });

  it("makes each food word singular once", () => {
    expect(parseQuery("noodles noodle").food).toEqual(["noodle"]);
  });
});
