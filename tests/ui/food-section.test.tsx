import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DietBadge, FoodPrompt } from "@/components/chat/food-prompt";
import { FoodFields } from "@/components/profile-fields";
import { ALLERGEN_INFO } from "@/core/allergens";
import { ALLERGENS } from "@/core/constants";

const noop = () => undefined;
const html = (value: Partial<{ diet: string; allergens: string[]; custom: string[]; budget: string }> = {}, foodSet = true) =>
  renderToStaticMarkup(<FoodFields value={{ diet: "veg", allergens: [], custom: [], budget: "", ...value }} foodSet={foodSet} onChange={noop} />);

describe("food section", () => {
  it("gives each diet a one-line meaning", () => {
    const h = html();
    expect(h).toContain("Eggetarian");
    expect(h).toContain("Vegetarian, plus eggs.");
    expect(h).toContain("Vegetarian, no onion, garlic or root vegetables.");
    expect(h).toContain("No restriction.");
  });
  it("lists the 7 tracked allergies with what each includes, from one source", () => {
    const h = html();
    for (const a of ALLERGENS) {
      expect(h).toContain(ALLERGEN_INFO[a].name);
      expect(h).toContain(`Includes ${ALLERGEN_INFO[a].includes}.`);
    }
    expect(ALLERGENS).toHaveLength(7);
  });
  it("shows custom allergies as removable chips with the dish-name note and the caps", () => {
    const h = html({ custom: ["mushroom", "kiwi"] });
    expect(h).toContain("mushroom");
    expect(h).toContain('aria-label="Remove kiwi"');
    expect(h).toContain("dish names only");
    expect(h).toContain("tell the restaurant too");
    expect(h).toContain("Up to 10, 30 letters each.");
    expect(h).toContain('maxLength="30"');
  });
  it("shows the dish-name note only once a custom allergy exists", () => {
    expect(html({ custom: [] })).not.toContain("dish names only");
    expect(html({ custom: ["kiwi"] })).toContain("dish names only");
  });
  it("has a visible label for the custom box and no guessed diet when food is not set", () => {
    const h = html({ diet: "" }, false);
    expect(h).toContain('for="custom-allergy"');
    expect(h).toContain("Not set yet");
    expect(h).not.toContain('aria-pressed="true"');
  });
  it("hides Not set yet once food is set", () => {
    expect(html({ diet: "jain" })).not.toContain("Not set yet");
    expect(html({ diet: "jain" })).toContain('aria-pressed="true"');
  });
});

describe("chat food prompt", () => {
  it("shows one line linking to the food section while food is not set", () => {
    const h = renderToStaticMarkup(<FoodPrompt foodSet={false} />);
    expect(h).toContain("Set your diet and allergies so Genie never suggests something you can&#x27;t eat.");
    expect(h).toContain('href="/profile#food"');
  });
  it("shows nothing once food is set", () => {
    expect(renderToStaticMarkup(<FoodPrompt foodSet />)).toBe("");
  });
  it("sidebar badge never guesses a diet", () => {
    expect(renderToStaticMarkup(<DietBadge foodSet={false} diet="nonveg" />)).toContain("Diet not set yet");
    expect(renderToStaticMarkup(<DietBadge foodSet={false} diet="nonveg" />)).not.toContain("Non-veg");
    expect(renderToStaticMarkup(<DietBadge foodSet diet="jain" />)).toContain("Jain");
  });
});

describe("food section screen reader labels", () => {
  it("groups diet and allergies in a fieldset with a legend, and hides the selected glyph from the button name", () => {
    const h = html({ allergens: ["peanut"] });
    expect(h.match(/<fieldset/g)).toHaveLength(2);
    expect(h).toContain("<legend");
    expect(h).toContain('<span aria-hidden="true">✕ </span>');
  });
});
