// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { FoodFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { customCopy, type FoodValue } from "@/components/food-state";
import { ALLERGENS, CITIES, CUSTOM_ALLERGENS_MAX, DIETS } from "@/core/constants";

const empty: FoodValue = { diet: "", allergens: [], custom: [], budget: "" };

/** Holds the form the way the profile page does, and records every change the fields report. */
function setup(initial: FoodValue = empty, foodSet = false) {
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
  const view = render(<Page />);
  return { view, changes, user: userEvent.setup() };
}
const pressed = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
const customBox = () => screen.getByRole("textbox", { name: /add your own/i }) as HTMLInputElement;
const addButton = () => within(customBox().parentElement!).getByRole("button");
const alertText = () => screen.getByRole("alert").textContent;
const liveNotes = () => Array.from(document.querySelectorAll('p[aria-live="polite"]')).map((p) => p.textContent ?? "");

describe("diet and allergy buttons", () => {
  it("one diet button per diet, marking only the chosen one", async () => {
    const { changes, user } = setup({ ...empty, diet: DIETS[1] });
    const diets = pressed().slice(0, DIETS.length);
    expect(diets.map((b) => b.getAttribute("aria-pressed") === "true")).toEqual(DIETS.map((d) => d === DIETS[1]));
    await user.click(diets[0]!);
    expect(changes).toEqual([{ diet: DIETS[0] }]);
    expect(pressed()[0]!.getAttribute("aria-pressed")).toBe("true");
  });

  it("warns that food is not set only before any choice on an account that never saved it", () => {
    const warning = (foodSet: boolean, diet: string) => {
      const { view } = setup({ ...empty, diet }, foodSet);
      const count = document.querySelectorAll("strong").length;
      view.unmount();
      return count;
    };
    expect(warning(false, "")).toBe(1);
    expect(warning(true, "")).toBe(0);
    expect(warning(false, DIETS[0])).toBe(0);
  });

  it("an allergen button switches it on, and pressing again switches it off", async () => {
    const { changes, user } = setup();
    const first = () => pressed()[DIETS.length]!;
    await user.click(first());
    expect(changes[0]).toEqual({ allergens: [ALLERGENS[0]] });
    expect(first().getAttribute("aria-pressed")).toBe("true");
    await user.click(first());
    expect(changes[1]).toEqual({ allergens: [] });
    expect(first().getAttribute("aria-pressed")).toBe("false");
  });
});

describe("own allergies", () => {
  it("adds a word the menu does not track, clears the box and keeps typing focus there", async () => {
    const word = "mushroom";
    const { changes, user } = setup();
    await user.type(customBox(), word);
    await user.click(addButton());
    expect(changes).toEqual([{ allergens: [], custom: [word] }]);
    expect(customBox().value).toBe("");
    expect(document.activeElement).toBe(customBox());
    expect(document.body.textContent).toContain(word);
  });

  it("Enter adds, and other keys do not", async () => {
    const { changes, user } = setup();
    await user.type(customBox(), "kiwi");
    expect(fireEvent.keyDown(customBox(), { key: "a" })).toBe(true);
    expect(changes).toHaveLength(0);
    expect(fireEvent.keyDown(customBox(), { key: "Enter" })).toBe(false);
    expect(changes).toHaveLength(1);
  });

  it("a word for a tracked allergen switches that one on and says so", async () => {
    const { changes, user } = setup();
    await user.type(customBox(), ALLERGENS[0]);
    await user.click(addButton());
    expect(changes[0]!.allergens).toContain(ALLERGENS[0]);
    expect(changes[0]!.custom).toEqual([]);
    expect(liveNotes().some((t) => t.length > 0)).toBe(true);
  });

  it.each([
    ["nothing typed", "", customCopy.empty],
    ["no letters", "123", customCopy.letters],
  ])("%s: shows what to do and changes nothing", async (_name, text, message) => {
    const { changes, user } = setup();
    if (text) await user.type(customBox(), text);
    await user.click(addButton());
    expect(alertText()).toBe(message);
    expect(changes).toHaveLength(0);
  });

  it("refuses a repeat, and refuses more than the allowed number", async () => {
    const existing = Array.from({ length: CUSTOM_ALLERGENS_MAX }, (_, i) => `${"abcdefghijklmnop"[i]}${"xyz".repeat(2)}`);
    const { user } = setup({ ...empty, custom: existing });
    await user.type(customBox(), existing[0]!);
    await user.click(addButton());
    expect(alertText()).toBe(customCopy.already);
    await user.clear(customBox());
    await user.type(customBox(), "fresh");
    await user.click(addButton());
    expect(alertText()).toBe(customCopy.full);
  });

  it("the message goes away when typing again", async () => {
    const { user } = setup();
    await user.click(addButton());
    expect(alertText()).toBe(customCopy.empty);
    await user.type(customBox(), "a");
    expect(alertText()).toBe("");
  });

  it("lists each own allergy with a remove button, and removing drops only that one", async () => {
    const { changes, user } = setup({ ...empty, custom: ["kiwi", "fig"] }, true);
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    await user.click(within(items[0]!).getByRole("button"));
    expect(changes).toEqual([{ custom: ["fig"] }]);
    expect(screen.getAllByRole("list")).toHaveLength(1);
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(1);
  });

  it("shows no list or caution when there are none", () => {
    setup();
    expect(screen.queryAllByRole("list")).toHaveLength(0);
  });
});

describe("budget", () => {
  it("reports typing as text, so an empty box means no limit", async () => {
    const { changes, user } = setup({ ...empty, budget: "300" });
    const budget = screen.getByLabelText(/budget/i) as HTMLInputElement;
    expect(budget.value).toBe("300");
    await user.clear(budget);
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
