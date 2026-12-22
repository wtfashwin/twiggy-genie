"use client";

import { ALLERGENS, CITIES, DIETS, type City } from "@/core/constants";
import { CITY_CENTRE_ID, LOCALITIES } from "@/core/localities";

import { Field, Group, Input, Select, cn } from "./ui";

export interface ProfileForm {
  diet: string;
  allergens: string[];
  city: City;
  locality: string;
  budget: string;
}

export const DEFAULT_PROFILE: ProfileForm = { diet: "veg", allergens: [], city: "Bengaluru", locality: CITY_CENTRE_ID, budget: "500" };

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

export function toProfileBody(form: ProfileForm) {
  return { diet: form.diet, allergens: form.allergens, city: form.city, locality: form.locality, budget: form.budget === "" ? null : Number(form.budget) };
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
                "h-10 rounded-lg border text-sm transition-colors",
                value.diet === d ? "border-orange-500 bg-orange-50 font-medium text-orange-800" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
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
                  "h-10 rounded-full border px-3.5 text-[13px] transition-colors",
                  on ? "border-red-300 bg-red-50 font-medium text-red-700" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
                )}
              >
                {on ? "✕ " : ""}
                {ALLERGEN_LABEL[a]}
              </button>
            );
          })}
        </div>
      </Group>
      {/* Two columns, not three: in a narrow card three cut off "Bengaluru" and long area names. Budget wraps to its own row. */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="City">
          <Select value={value.city} onChange={(e) => set({ city: e.target.value as City, locality: CITY_CENTRE_ID })}>
            {CITIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        <Field label="Deliver to">
          <Select value={value.locality} onChange={(e) => set({ locality: e.target.value })}>
            <option value={CITY_CENTRE_ID}>City centre</option>
            {LOCALITIES[value.city].map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Budget per order (₹)" hint="Orders above it need a second yes.">
          <Input type="number" min={0} step={50} inputMode="numeric" value={value.budget} onChange={(e) => set({ budget: e.target.value })} placeholder="No limit" />
        </Field>
      </div>
    </div>
  );
}

/** Finds the locality preset for a saved delivery label such as "Indiranagar, Bengaluru". */
export function localityFromLabel(city: City, label: string): string {
  return LOCALITIES[city].find((l) => `${l.label}, ${city}` === label)?.id ?? CITY_CENTRE_ID;
}
