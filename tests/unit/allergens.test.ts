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
    const { unknown } = normalizeAllergens(["Crème brûlée", "café sesame"]);
    expect(unknown).toEqual(["cafe sesame", "creme brulee"]);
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

  it.each([
    ["peanuts and dairy", ["dairy", "peanut"]],
    ["peanut/dairy", ["dairy", "peanut"]],
    ["peanuts; milk", ["dairy", "peanut"]],
    ["eggs & prawns", ["egg", "shellfish"]],
    ["soy or gluten", ["gluten", "soy"]],
    ["I am allergic to peanuts", ["peanut"]],
    ["I'm allergic to milk", ["dairy"]],
    ["I have a nut allergy", ["peanut", "tree_nut"]],
    ["soy milk", ["soy"]],
    ["buttermilk", ["dairy"]],
    ["pine nuts", ["tree_nut"]],
    ["crustaceans", ["shellfish"]],
    ["peanuts and also dairy", ["dairy", "peanut"]],
    ["I am very allergic to milk", ["dairy"]],
    ["allergic to nuts, especially cashews", ["peanut", "tree_nut"]],
  ])("reads %s as the allergens it names", (phrase, allergens) => {
    const r = normalizeAllergens([phrase]);
    expect([...r.known].sort()).toEqual(allergens);
    expect(r.unknown).toEqual([]);
  });

  it.each([
    "peanuts and sesame",
    "peanuts sesame",
    "sesame milk",
    "very allergic to sesame",
    "I am very allergic to sesame",
    "especially sesame",
    "my sesame allergy",
    "sesame allergies",
    "I cannot eat sesame",
    "i m allergic to sesame",
    "allergic to nuts and also sesame",
    "severe sesame allergy",
    "sesame please",
    "sesame as I am allergic",
    "severe allergy to sesame, please be careful",
    "can't eat sesame at all",
  ])("stores the untracked sesame in %s as a name a dish can match", (phrase) => {
    const { unknown } = normalizeAllergens([phrase]);
    expect(unknown).toEqual(["sesame"]);
    expect(nameMentions("Sesame Chaat", unknown[0])).toBe(true);
  });

  it.each([
    ["dahi", "dairy"],
    ["doodh", "dairy"],
    ["malai", "dairy"],
    ["mungfali", "peanut"],
    ["moong phali", "peanut"],
    ["dry fruits", "tree_nut"],
  ])("maps the Hindi word %s to %s", (word, allergen) => {
    expect(normalizeAllergens([word])).toEqual({ known: [allergen], unknown: [] });
  });

  it("reads an object property name as a plain word", () => {
    expect(normalizeAllergens(["constructor", "__proto__"])).toEqual({ known: [], unknown: ["__proto__", "constructor"] });
  });

  it("does not split inside a word", () => {
    expect(normalizeAllergens(["candy"]).unknown).toEqual(["candy"]);
  });

  it("keeps a leading free in an untracked name", () => {
    expect(normalizeAllergens(["free range chicken"]).unknown).toEqual(["free range chicken"]);
  });

  it("still reports a word it cannot map", () => {
    expect(normalizeAllergens(["Sesame"])).toEqual({ known: [], unknown: ["sesame"] });
  });
});
