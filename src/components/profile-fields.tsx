"use client";

import { useRef, useState } from "react";

import { ALLERGEN_INFO } from "@/core/allergens";
import {
  ALLERGENS,
  CUSTOM_ALLERGEN_MAX_LENGTH,
  CUSTOM_ALLERGENS_MAX,
  DIETS,
  MAX_BUDGET_INR,
  type City,
  type Diet,
} from "@/core/constants";

import { addCustomAllergen, foodKey, liveMessage, type FoodValue } from "./food-state";
import type { Pick } from "./location-state";
import { Button, Field, Group, Input, cn } from "./ui";

export interface ProfileForm extends FoodValue {
  city: City;
  /** What the user picked this visit. Undefined means nothing new: the server keeps the saved point. */
  pick?: Pick;
  addressLine: string;
}

const copy = {
  title: "Your food",
  notSet: "Not set yet",
  notSetHint: "Until you choose, Genie does not filter by diet or allergies.",
  dietLabel: "Diet",
  dietHint:
    "Genie and every connected AI assistant will only offer dishes that fit.",
  allergyLabel: "Allergies",
  allergyHint:
    "Dishes with these are never added to your cart. Pick as many as you need.",
  customLabel: "Add your own",
  customHint: `For any other allergy, like mushroom. Up to ${CUSTOM_ALLERGENS_MAX}, ${CUSTOM_ALLERGEN_MAX_LENGTH} letters each.`,
  customNote:
    "We do not have allergy data for these. We check them against dish names only, so tell the restaurant too.",
  customAdd: "Add",
  customRemove: (name: string) => `Remove ${name}`,
  budgetLabel: "Default budget per order (₹)",
  budgetHint: "Orders above it need a second yes. Leave empty for no limit.",
};

const DIET_INFO: Record<Diet, { name: string; meaning: string }> = {
  veg: { name: "Vegetarian", meaning: "No meat, fish or eggs." },
  eggetarian: { name: "Eggetarian", meaning: "Vegetarian, plus eggs." },
  jain: {
    name: "Jain",
    meaning: "Vegetarian, no onion, garlic or root vegetables.",
  },
  nonveg: { name: "Non-veg", meaning: "No restriction." },
};

/** `savedAddress` is what the server already holds: the line is sent only when it differs, so an untouched line is never overwritten. */
export function toProfileBody(form: ProfileForm, savedAddress = "") {
  const allergens = [...form.allergens, ...form.custom];
  // Diet and allergies are left out until the user chose something, so a place-only save never marks food as set.
  const foodChosen = form.diet !== "" || allergens.length > 0;
  return {
    ...(form.diet !== "" ? { diet: form.diet } : {}),
    ...(foodChosen ? { allergens } : {}),
    city: form.city,
    budget: form.budget === "" ? null : Number(form.budget),
    ...(form.pick ? { location: form.pick } : {}),
    ...(form.addressLine !== savedAddress
      ? { address_line: form.addressLine }
      : {}),
  };
}

export function FoodFields({
  value,
  foodSet,
  onChange,
}: {
  value: FoodValue;
  foodSet: boolean;
  onChange: (next: Partial<FoodValue>) => void;
}) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ error?: string; note?: string; at: string }>({ at: "" });
  const customRef = useRef<HTMLInputElement>(null);
  const shown = liveMessage(message, value);
  const add = () => {
    const r = addCustomAllergen(value, text);
    setMessage({ error: r.error, note: r.note, at: foodKey(r.error ? value : r) });
    if (r.error) return;
    setText("");
    onChange({ allergens: r.allergens, custom: r.custom });
    // The Add button was tapped: put the cursor back so the next allergy needs no extra tap.
    customRef.current?.focus();
  };
  return (
    <div className="grid gap-6">
      <Group label={copy.dietLabel} hint={copy.dietHint}>
        {!foodSet && value.diet === "" && (
          <p className="text-base text-stone-900">
            <strong>{copy.notSet}.</strong> {copy.notSetHint}
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {DIETS.map((d) => (
            <button
              type="button"
              key={d}
              aria-pressed={value.diet === d}
              onClick={() => onChange({ diet: d })}
              className={cn(
                "grid min-h-11 content-start gap-0.5 rounded-lg border px-3 py-2 text-left text-base transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700",
                value.diet === d
                  ? "border-orange-700 bg-orange-50 text-orange-950"
                  : "border-stone-500 bg-white text-stone-800 hover:bg-stone-50",
              )}
            >
              <span className="font-medium">{DIET_INFO[d].name}</span>
              <span className="text-stone-700">{DIET_INFO[d].meaning}</span>
            </button>
          ))}
        </div>
      </Group>
      <Group label={copy.allergyLabel} hint={copy.allergyHint}>
        <div className="grid gap-2 sm:grid-cols-2">
          {ALLERGENS.map((a) => {
            const on = value.allergens.includes(a);
            return (
              <button
                type="button"
                key={a}
                aria-pressed={on}
                onClick={() =>
                  onChange({
                    allergens: on
                      ? value.allergens.filter((x) => x !== a)
                      : [...value.allergens, a],
                  })
                }
                className={cn(
                  "grid min-h-11 content-start gap-0.5 rounded-lg border px-3 py-2 text-left text-base transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700",
                  on
                    ? "border-red-700 bg-red-50 text-red-950"
                    : "border-stone-500 bg-white text-stone-800 hover:bg-stone-50",
                )}
              >
                <span className="font-medium">
                  {on && <span aria-hidden="true">✕ </span>}
                  {ALLERGEN_INFO[a].name}
                </span>
                <span className="text-stone-700">
                  Includes {ALLERGEN_INFO[a].includes}.
                </span>
              </button>
            );
          })}
        </div>
      </Group>
      <div className="grid gap-2">
        <label
          htmlFor="custom-allergy"
          className="text-base font-medium text-stone-800"
        >
          {copy.customLabel}
        </label>
        <div className="flex gap-2">
          <Input
            id="custom-allergy"
            ref={customRef}
            className="min-w-0 flex-1"
            value={text}
            maxLength={CUSTOM_ALLERGEN_MAX_LENGTH}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="custom-allergy-hint"
            onChange={(e) => {
              setText(e.target.value);
              setMessage({ at: "" });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button type="button" variant="secondary" size="lg" onClick={add}>
            {copy.customAdd}
          </Button>
        </div>
        <p id="custom-allergy-hint" className="text-base text-stone-700">
          {copy.customHint}
        </p>
        <div role="alert">
          {shown.error && (
            <p className="text-base text-red-800">{shown.error}</p>
          )}
        </div>
        <p aria-live="polite" className="text-base text-stone-800">
          {shown.note ?? ""}
        </p>
        {value.custom.length > 0 && <p className="text-base text-stone-800">{copy.customNote}</p>}
        {value.custom.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label={copy.customLabel}>
            {value.custom.map((c) => (
              <li
                key={c}
                className="inline-flex items-center gap-1 rounded-full border border-red-700 bg-red-50 py-0.5 pl-4 pr-1 text-base text-red-950"
              >
                {c}
                <button
                  type="button"
                  aria-label={copy.customRemove(c)}
                  className="grid size-11 place-items-center rounded-full hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-orange-700"
                  onClick={() =>
                    onChange({ custom: value.custom.filter((x) => x !== c) })
                  }
                >
                  <span aria-hidden="true">✕</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Field label={copy.budgetLabel} hint={copy.budgetHint}>
        <Input
          type="number"
          min={0}
          max={MAX_BUDGET_INR}
          step={50}
          inputMode="numeric"
          value={value.budget}
          onChange={(e) => onChange({ budget: e.target.value })}
        />
      </Field>
    </div>
  );
}

export const FOOD_TITLE = copy.title;
