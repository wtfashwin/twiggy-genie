import { describe, expect, it } from "vitest";

import { addCustomAllergen, foodKey, liveMessage, foodChanged, profileChanged, type FoodValue } from "@/components/food-state";
import { searchKeyAction } from "@/components/location-state";
import { toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { CUSTOM_ALLERGEN_MAX_LENGTH, CUSTOM_ALLERGENS_MAX } from "@/core/constants";

const food = (patch: Partial<FoodValue> = {}): FoodValue => ({ diet: "", allergens: [], custom: [], budget: "", ...patch });
const form = (patch: Partial<ProfileForm> = {}): ProfileForm => ({ ...food(), city: "Pune", addressLine: "", ...patch });

describe("add your own allergy", () => {
  it("adds a word as a lower-case chip", () => {
    expect(addCustomAllergen(food(), "  Mushroom ")).toEqual({ allergens: [], custom: ["mushroom"] });
  });
  it("switches on a tracked allergy instead of making a custom one", () => {
    const r = addCustomAllergen(food(), "peanuts");
    expect(r.custom).toEqual([]);
    expect(r.allergens).toEqual(["peanut"]);
    expect(r.note).toContain("Peanuts");
  });
  it("refuses empty, symbols only, too long, repeated and over the cap, each with what to do", () => {
    expect(addCustomAllergen(food(), "  ").error).toMatch(/Type an allergy/);
    expect(addCustomAllergen(food(), "123").error).toMatch(/letters only/);
    expect(addCustomAllergen(food(), "a".repeat(CUSTOM_ALLERGEN_MAX_LENGTH + 1)).error).toMatch(/or fewer/);
    expect(addCustomAllergen(food({ custom: ["mushroom"] }), "Mushroom").error).toMatch(/already/);
    const full = Array.from({ length: CUSTOM_ALLERGENS_MAX }, (_, i) => `food${String.fromCharCode(97 + i)}`);
    const r = addCustomAllergen(food({ custom: full }), "kiwi");
    expect(r.error).toMatch(/Remove one/);
    expect(r.custom).toEqual(full);
  });
});

describe("save bar", () => {
  it("is quiet until something changes", () => {
    expect(profileChanged(form(), form())).toBe(false);
    expect(profileChanged(form({ diet: "veg" }), form())).toBe(true);
    expect(profileChanged(form({ custom: ["kiwi"] }), form())).toBe(true);
    expect(profileChanged(form({ city: "Mumbai" }), form())).toBe(true);
    expect(profileChanged(form({ pick: { source: "centre" } }), form())).toBe(true);
    expect(profileChanged(form({ addressLine: "Flat 4" }), form())).toBe(true);
  });
  it("ignores the order of allergies", () => {
    expect(foodChanged(food({ allergens: ["dairy", "egg"] }), food({ allergens: ["egg", "dairy"] }))).toBe(false);
  });
});

describe("profile body", () => {
  it("sends no diet and no allergies while food is not chosen", () => {
    const body = toProfileBody(form());
    expect(body).not.toHaveProperty("diet");
    expect(body).not.toHaveProperty("allergens");
  });
  it("sends tracked and custom allergies together once chosen", () => {
    expect(toProfileBody(form({ diet: "jain", allergens: ["egg"], custom: ["kiwi"] }))).toMatchObject({ diet: "jain", allergens: ["egg", "kiwi"] });
  });
});

describe("search box keys", () => {
  it("moves through results and wraps", () => {
    expect(searchKeyAction("ArrowDown", 3, 2)).toEqual({ kind: "move", active: 0 });
    expect(searchKeyAction("ArrowUp", 3, 0)).toEqual({ kind: "move", active: 2 });
  });
  it("Enter picks only a highlighted result, never result 0 by itself", () => {
    expect(searchKeyAction("Enter", 3, -1)).toEqual({ kind: "search" });
    expect(searchKeyAction("Enter", 0, -1)).toEqual({ kind: "search" });
    expect(searchKeyAction("Enter", 3, 1)).toEqual({ kind: "pick", index: 1 });
  });
  it("Escape closes only an open list; other keys are left alone", () => {
    expect(searchKeyAction("Escape", 2, 0)).toEqual({ kind: "close" });
    expect(searchKeyAction("Escape", 0, -1)).toEqual({ kind: "none" });
    expect(searchKeyAction("a", 2, 0)).toEqual({ kind: "none" });
  });
});

describe("allergy messages go stale when the list changes", () => {
  it("shows a message only while the list is the one it was about", () => {
    const v = food({ custom: ["a"] });
    const msg = { error: "full", at: foodKey(v) };
    expect(liveMessage(msg, v)).toEqual({ error: "full" });
    expect(liveMessage(msg, food({ custom: [] }))).toEqual({});
    expect(liveMessage(msg, food({ custom: ["a"], allergens: ["peanut"] }))).toEqual({});
  });
});
