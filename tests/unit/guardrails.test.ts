import { describe, expect, it } from "vitest";

import { normalizeAllergens } from "@/core/allergens";
import type { Diet, VegType } from "@/core/constants";
import { isAtLeastAsStrict, parseDiet, stricterDiet } from "@/core/diet";
import { checkDishSafety } from "@/core/guardrails";

describe("diet matrix", () => {
  const cases: Array<[Diet, VegType, boolean, boolean]> = [
    ["veg", "veg", false, true],
    ["veg", "egg", false, false],
    ["veg", "nonveg", false, false],
    ["eggetarian", "veg", false, true],
    ["eggetarian", "egg", false, true],
    ["eggetarian", "nonveg", false, false],
    ["jain", "veg", true, true],
    ["jain", "veg", false, false],
    ["jain", "egg", false, false],
    ["jain", "nonveg", false, false],
    ["nonveg", "veg", false, true],
    ["nonveg", "egg", false, true],
    ["nonveg", "nonveg", false, true],
  ];
  it.each(cases)("%s diet, %s dish (jain_friendly=%s) → safe=%s", (diet, vegType, jainFriendly, safe) => {
    const verdict = checkDishSafety({ diet, allergens: [], untracked: [] }, { name: "Dish", vegType, jainFriendly, allergens: [] });
    expect(verdict.safe).toBe(safe);
    if (!safe) expect(verdict.blocks[0]?.code).toBe("DIET_CONFLICT");
  });
});

describe("allergen checks", () => {
  it("blocks a dish that carries the user's allergen and names it", () => {
    const verdict = checkDishSafety(
      { diet: "nonveg", allergens: ["peanut"], untracked: [] },
      { name: "Dish", vegType: "nonveg", jainFriendly: false, allergens: ["peanut", "soy"] },
    );
    expect(verdict.safe).toBe(false);
    expect(verdict.blocks).toEqual([expect.objectContaining({ code: "ALLERGEN_CONFLICT", allergens: ["peanut"] })]);
  });

  it("reports diet and allergen conflicts together", () => {
    const verdict = checkDishSafety(
      { diet: "veg", allergens: ["egg"], untracked: [] },
      { name: "Dish", vegType: "egg", jainFriendly: false, allergens: ["egg", "gluten"] },
    );
    expect(verdict.blocks.map((b) => b.code).sort()).toEqual(["ALLERGEN_CONFLICT", "DIET_CONFLICT"]);
  });

  it("allows a dish with unrelated allergens", () => {
    const verdict = checkDishSafety(
      { diet: "veg", allergens: ["shellfish"], untracked: [] },
      { name: "Dish", vegType: "veg", jainFriendly: false, allergens: ["dairy"] },
    );
    expect(verdict.safe).toBe(true);
  });
});

describe("untracked allergens, matched by dish name", () => {
  const verdict = (untracked: string[], name: string) =>
    checkDishSafety({ diet: "nonveg", allergens: [], untracked }, { name, vegType: "veg", jainFriendly: false, allergens: [] });

  it("blocks a name that contains the word, ignoring case, plurals and separators", () => {
    expect(verdict(["mushroom"], "Mushroom Soup").safe).toBe(false);
    expect(verdict(["mushroom"], "Crispy Mushrooms").safe).toBe(false);
    expect(verdict(["mushroom"], "Wild-MUSHROOM Risotto").safe).toBe(false);
    expect(verdict(["black pepper"], "Black_Pepper Chicken").safe).toBe(false);
    expect(verdict(["black-pepper"], "Black   Pepper Chicken").safe).toBe(false);
    expect(verdict(["mushroom"], "Mushroom Soup").blocks[0]).toMatchObject({ code: "ALLERGEN_CONFLICT", allergens: ["mushroom"] });
  });

  it("matches -es and -ies plurals, plural allergens and accents", () => {
    expect(verdict(["tomato"], "Tomatoes Soup").safe).toBe(false);
    expect(verdict(["strawberry"], "Strawberries Cake").safe).toBe(false);
    expect(verdict(["peach"], "Peaches Melba").safe).toBe(false);
    expect(verdict(["mushrooms"], "Mushroom Biryani").safe).toBe(false);
    expect(verdict(["sesame seeds"], "Sesame Seed Bagel").safe).toBe(false);
    expect(verdict(["creme"], "Café Crème").safe).toBe(false);
  });

  it("allows a name where the word is only part of another word", () => {
    expect(verdict(["corn"], "Cornflakes Chaat").safe).toBe(true);
    expect(verdict(["corn"], "Popcorn Chicken").safe).toBe(true);
    expect(verdict(["mushroom"], "Paneer Tikka").safe).toBe(true);
    expect(verdict([], "Mushroom Soup").safe).toBe(true);
  });
});

describe("normalizeAllergens", () => {
  it("maps everyday words onto the dataset vocabulary", () => {
    expect(normalizeAllergens(["Peanuts", "milk", "Soya", "tree-nut", "prawns", "wheat", "eggs"]).known).toEqual([
      "peanut",
      "tree_nut",
      "dairy",
      "gluten",
      "soy",
      "egg",
      "shellfish",
    ]);
  });

  it("treats a generic nut allergy as both peanut and tree nut", () => {
    expect(normalizeAllergens(["nuts"]).known).toEqual(["peanut", "tree_nut"]);
  });

  it("keeps words it cannot map so callers can warn", () => {
    expect(normalizeAllergens(["sesame", "peanut"])).toEqual({ known: ["peanut"], unknown: ["sesame"] });
  });
});

describe("diet parsing and strictness", () => {
  it("parses common spellings", () => {
    expect(parseDiet("Non-Veg")).toBe("nonveg");
    expect(parseDiet("vegetarian")).toBe("veg");
    expect(parseDiet("eggetarian")).toBe("eggetarian");
    expect(parseDiet("JAIN")).toBe("jain");
    expect(parseDiet("vegan")).toBeUndefined();
  });

  it("only lets constraints tighten", () => {
    expect(stricterDiet("nonveg", "veg")).toBe("veg");
    expect(stricterDiet("jain", "veg")).toBe("jain");
    expect(isAtLeastAsStrict("veg", "eggetarian")).toBe(true);
    expect(isAtLeastAsStrict("nonveg", "veg")).toBe(false);
  });
});
