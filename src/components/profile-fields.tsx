"use client";

import { ALLERGENS, DIETS, MAX_BUDGET_INR, type City } from "@/core/constants";

import type { Pick } from "./location-state";
import { Field, Group, Input, cn } from "./ui";

export interface ProfileForm {
  diet: string;
  allergens: string[];
  city: City;
  budget: string;
  /** What the user picked this visit. Undefined means nothing new: the server keeps the saved point. */
  pick?: Pick;
  addressLine: string;
}

export const DEFAULT_PROFILE: ProfileForm = { diet: "veg", allergens: [], city: "Bengaluru", budget: "500", addressLine: "" };

const DIET_LABEL: Record<string, string> = { veg: "Vegetarian", eggetarian: "Eggetarian", jain: "Jain", nonveg: "Non-veg" };
const ALLERGEN_LABEL: Record<string, string> = {
  peanut: "Peanut",
  tree_nut: "Tree nuts",
  dairy: "Dairy",
  gluten: "Gluten",
  soy: "Soy",
  egg: "Egg",
  shellfish: "Shellfish",
};

/** `savedAddress` is what the server already holds: the line is sent only when it differs, so an untouched line is never overwritten. */
export function toProfileBody(form: ProfileForm, savedAddress = "") {
  return {
    diet: form.diet,
    allergens: form.allergens,
    city: form.city,
    budget: form.budget === "" ? null : Number(form.budget),
    ...(form.pick ? { location: form.pick } : {}),
    ...(form.addressLine !== savedAddress ? { address_line: form.addressLine } : {}),
  };
}

export function ProfileFields({ value, onChange }: { value: ProfileForm; onChange: (next: ProfileForm) => void }) {
  const set = (patch: Partial<ProfileForm>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-5">
      <Group label="Diet" hint="Genie and every connected AI assistant will only offer dishes that fit.">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {DIETS.map((d) => (
            <button
              type="button"
              key={d}
              aria-pressed={value.diet === d}
              onClick={() => set({ diet: d })}
              className={cn(
                "min-h-11 rounded-lg border text-base transition-colors",
                value.diet === d ? "border-orange-600 bg-orange-50 font-medium text-orange-900" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
              )}
            >
              {DIET_LABEL[d]}
            </button>
          ))}
        </div>
      </Group>
      <Group label="Allergies" hint="Dishes containing these are never added to your cart.">
        <div className="flex flex-wrap gap-2">
          {ALLERGENS.map((a) => {
            const on = value.allergens.includes(a);
            return (
              <button
                type="button"
                key={a}
                aria-pressed={on}
                onClick={() => set({ allergens: on ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] })}
                className={cn(
                  "min-h-11 rounded-full border px-4 text-base transition-colors",
                  on ? "border-red-400 bg-red-50 font-medium text-red-800" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
                )}
              >
                {on ? "✕ " : ""}
                {ALLERGEN_LABEL[a]}
              </button>
            );
          })}
        </div>
      </Group>
      <Field label="Default budget per order (₹)" hint="Orders above it need a second yes. Leave empty for no limit.">
        <Input type="number" min={0} max={MAX_BUDGET_INR} step={50} inputMode="numeric" value={value.budget} onChange={(e) => set({ budget: e.target.value })} />
      </Field>
    </div>
  );
}
