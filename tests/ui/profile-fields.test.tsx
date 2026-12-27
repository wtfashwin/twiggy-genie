import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));

import { FoodFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { customCopy, type FoodValue } from "@/components/food-state";
import { ALLERGENS, CITIES, CUSTOM_ALLERGENS_MAX, DIETS } from "@/core/constants";

import { by, field, mount, typed, type App } from "./support/mini-dom";

const empty: FoodValue = { diet: "", allergens: [], custom: [], budget: "" };

/** Holds the form the way the profile page does, and records every change the fields report. */
function render(initial: FoodValue = empty, foodSet = false) {
  const changes: Array<Partial<FoodValue>> = [];
  const Page = () => {
    const [value, setValue] = useState(initial);
    return (
      <FoodFields
        value={value}
        foodSet={foodSet}
        onChange={(next) => {
          changes.push(next);
          setValue((v) => ({ ...v, ...next }));
        }}
      />
    );
  };
  return { app: mount(<Page />), changes };
}
const pressed = (app: App) => app.all((n) => n.type === "button" && "aria-pressed" in n.props);
const customBox = (app: App) => field(app, /add your own/i);
const addButton = (app: App) => app.within(app.get((n) => n.type === "div" && n.children.includes(customBox(app))), by.type("button"))[0]!;
const alertText = (app: App) => app.text(app.get(by.role("alert")));

describe("diet and allergy buttons", () => {
  it("one diet button per diet, marking only the chosen one", async () => {
    const { app, changes } = render({ ...empty, diet: DIETS[1] });
    const diets = pressed(app).slice(0, DIETS.length);
    expect(diets.map((b) => b.props["aria-pressed"])).toEqual(DIETS.map((d) => d === DIETS[1]));
    await app.fire(diets[0]!, "onClick");
    expect(changes).toEqual([{ diet: DIETS[0] }]);
    expect(pressed(app)[0]!.props["aria-pressed"]).toBe(true);
  });

  it("warns that food is not set only before any choice on an account that never saved it", () => {
    const warning = (foodSet: boolean, diet: string) => render({ ...empty, diet }, foodSet).app.all((n) => n.type === "strong").length;
    expect(warning(false, "")).toBe(1);
    expect(warning(true, "")).toBe(0);
    expect(warning(false, DIETS[0])).toBe(0);
  });

  it("an allergen button switches it on, and pressing again switches it off", async () => {
    const { app, changes } = render();
    const first = () => pressed(app)[DIETS.length]!;
    await app.fire(first(), "onClick");
    expect(changes[0]).toEqual({ allergens: [ALLERGENS[0]] });
    expect(first().props["aria-pressed"]).toBe(true);
    await app.fire(first(), "onClick");
    expect(changes[1]).toEqual({ allergens: [] });
    expect(first().props["aria-pressed"]).toBe(false);
  });
});

describe("own allergies", () => {
  it("adds a word the menu does not track, clears the box and keeps typing focus there", async () => {
    const word = "mushroom";
    const { app, changes } = render();
    await app.fire(customBox(app), "onChange", typed(word));
    await app.fire(addButton(app), "onClick");
    expect(changes).toEqual([{ allergens: [], custom: [word] }]);
    expect(customBox(app).props.value).toBe("");
    expect(app.isFocused(customBox(app))).toBe(true);
    expect(app.text()).toContain(word);
  });

  it("Enter adds, and other keys do not", async () => {
    const { app, changes } = render();
    await app.fire(customBox(app), "onChange", typed("kiwi"));
    const stop = vi.fn();
    await app.fire(customBox(app), "onKeyDown", { key: "a", preventDefault: stop });
    expect(changes).toHaveLength(0);
    expect(stop).not.toHaveBeenCalled();
    await app.fire(customBox(app), "onKeyDown", { key: "Enter", preventDefault: stop });
    expect(stop).toHaveBeenCalled();
    expect(changes).toHaveLength(1);
  });

  it("a word for a tracked allergen switches that one on and says so", async () => {
    const { app, changes } = render();
    await app.fire(customBox(app), "onChange", typed(ALLERGENS[0]));
    await app.fire(addButton(app), "onClick");
    expect(changes[0]!.allergens).toContain(ALLERGENS[0]);
    expect(changes[0]!.custom).toEqual([]);
    const live = app.all((n) => n.type === "p" && n.props["aria-live"] === "polite").map((p) => app.text(p));
    expect(live.some((t) => t.length > 0)).toBe(true);
  });

  it.each([
    ["nothing typed", "", customCopy.empty],
    ["no letters", "123", customCopy.letters],
  ])("%s: shows what to do and changes nothing", async (_name, text, message) => {
    const { app, changes } = render();
    await app.fire(customBox(app), "onChange", typed(text));
    await app.fire(addButton(app), "onClick");
    expect(alertText(app)).toBe(message);
    expect(changes).toHaveLength(0);
  });

  it("refuses a repeat, and refuses more than the allowed number", async () => {
    const existing = Array.from({ length: CUSTOM_ALLERGENS_MAX }, (_, i) => `${"abcdefghijklmnop"[i]}${"xyz".repeat(2)}`);
    const { app } = render({ ...empty, custom: existing });
    await app.fire(customBox(app), "onChange", typed(existing[0]!));
    await app.fire(addButton(app), "onClick");
    expect(alertText(app)).toBe(customCopy.already);
    await app.fire(customBox(app), "onChange", typed("fresh"));
    await app.fire(addButton(app), "onClick");
    expect(alertText(app)).toBe(customCopy.full);
  });

  it("the message goes away when typing again", async () => {
    const { app } = render();
    await app.fire(addButton(app), "onClick");
    expect(alertText(app)).toBe(customCopy.empty);
    await app.fire(customBox(app), "onChange", typed("a"));
    expect(alertText(app)).toBe("");
  });

  it("lists each own allergy with a remove button, and removing drops only that one", async () => {
    const { app, changes } = render({ ...empty, custom: ["kiwi", "fig"] }, true);
    const list = app.get(by.type("ul"));
    const items = app.within(list, by.type("li"));
    expect(items).toHaveLength(2);
    await app.fire(app.within(items[0]!, by.type("button"))[0]!, "onClick");
    expect(changes).toEqual([{ custom: ["fig"] }]);
    expect(app.all(by.type("ul"))).toHaveLength(1);
    expect(app.within(app.get(by.type("ul")), by.type("li"))).toHaveLength(1);
  });

  it("shows no list or caution when there are none", () => {
    expect(render().app.all(by.type("ul"))).toHaveLength(0);
  });
});

describe("budget", () => {
  it("reports typing as text, so an empty box means no limit", async () => {
    const { app, changes } = render({ ...empty, budget: "300" });
    expect(field(app, /budget/i).props.value).toBe("300");
    await app.fire(field(app, /budget/i), "onChange", typed(""));
    expect(changes).toEqual([{ budget: "" }]);
  });
});

describe("what is sent when saving", () => {
  const base: ProfileForm = { diet: DIETS[0], allergens: [ALLERGENS[0]], custom: ["kiwi"], city: CITIES[0], budget: "250", addressLine: "Flat 1" };

  it("sends food, city, budget as a number, and a changed address line", () => {
    expect(toProfileBody(base, "")).toEqual({ diet: DIETS[0], allergens: [ALLERGENS[0], "kiwi"], city: CITIES[0], budget: 250, address_line: "Flat 1" });
  });

  it("leaves out an address line that is unchanged", () => {
    expect(toProfileBody(base, base.addressLine)).not.toHaveProperty("address_line");
  });

  it("sends no budget as null", () => {
    expect(toProfileBody({ ...base, budget: "" }, "").budget).toBeNull();
  });

  it("leaves food out until something was chosen", () => {
    const body = toProfileBody({ ...base, diet: "", allergens: [], custom: [] }, "");
    expect(body).not.toHaveProperty("diet");
    expect(body).not.toHaveProperty("allergens");
  });

  it("sends allergies alone when only they were chosen, and a fresh place pick when there is one", () => {
    const pick = { source: "gps", lat: 1, lng: 2 } as const;
    const body = toProfileBody({ ...base, diet: "", pick }, base.addressLine);
    expect(body).not.toHaveProperty("diet");
    expect(body.allergens).toEqual([ALLERGENS[0], "kiwi"]);
    expect(body.location).toEqual(pick);
  });

  it("treats a missing saved address as empty", () => {
    expect(toProfileBody({ ...base, addressLine: "" })).not.toHaveProperty("address_line");
  });
});
