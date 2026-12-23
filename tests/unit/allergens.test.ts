import { describe, expect, it } from "vitest";

import { nameMentions, normalizeAllergens } from "@/core/allergens";

describe("normalizeAllergens", () => {
  it("reads fullwidth letters as the plain word", () => {
    expect(normalizeAllergens(["ＰＥＡＮＵＴ"])).toEqual({ known: ["peanut"], unknown: [] });
  });

  it("keeps a word in another script as untracked instead of dropping it", () => {
    expect(normalizeAllergens(["花生"]).unknown).toEqual(["花生"]);
  });

  it("folds accents so a stored word still matches a dish name", () => {
    const { unknown } = normalizeAllergens(["Peanüt cheez", "café sesame"]);
    expect(unknown).toEqual(["cafe sesame", "peanut cheez"]);
    expect(nameMentions("Café Sesame Chaat", unknown[0])).toBe(true);
  });

  it.each([
    ["peanut butter", "peanut"],
    ["pea nuts", "peanut"],
    ["shell fish", "shellfish"],
    ["cashewnut", "tree_nut"],
    ["milk products", "dairy"],
    ["nut allergy", "tree_nut"],
    ["lactose intolerant", "dairy"],
    ["gluten-free", "gluten"],
    ["no dairy", "dairy"],
    ["No nuts", "peanut"],
    ["without egg", "egg"],
    ["allergic to peanuts", "peanut"],
    ["allergy to prawns", "shellfish"],
    ["sea food", "shellfish"],
  ])("maps %s to a tracked allergen", (word, allergen) => {
    const r = normalizeAllergens([word]);
    expect(r.known).toContain(allergen);
    expect(r.unknown).toEqual([]);
  });

  it("keeps a leading free in an untracked name", () => {
    expect(normalizeAllergens(["free range egg"]).unknown).toEqual(["free range egg"]);
  });

  it("still reports a word it cannot map", () => {
    expect(normalizeAllergens(["Sesame"])).toEqual({ known: [], unknown: ["sesame"] });
  });
});
