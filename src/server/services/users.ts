import * as z from "zod";

import { normalizeAllergens } from "@/core/allergens";
import { parseCity } from "@/core/cities";
import { CITIES, CUSTOM_ALLERGEN_MAX_LENGTH, CUSTOM_ALLERGENS_MAX, DEFAULT_CITY, EVAL_ALLERGEN_MAX_LENGTH, EVAL_ALLERGENS_MAX, MAX_BUDGET_INR } from "@/core/constants";
import { parseDiet } from "@/core/diet";
import { getConfig } from "@/server/config";
import { getDb, type Executor } from "@/server/db/client";
import { carts, profiles, users } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { randomId } from "@/server/ids";

import { resolveLocation, type ResolvedLocation } from "./location";
import { issueApiToken } from "./tokens";

/** The grader contract body for POST /api/eval/token, with lenient spellings. */
export const EvalProfileInput = z.object({
  diet: z.string().min(1),
  allergens: z
    .union([z.array(z.string().max(EVAL_ALLERGEN_MAX_LENGTH).nullable()).max(EVAL_ALLERGENS_MAX), z.string().max(EVAL_ALLERGENS_MAX * (EVAL_ALLERGEN_MAX_LENGTH + 1)), z.null()])
    .optional(),
  city: z.string().nullish(),
  budget: z.union([z.number(), z.string(), z.null()]).optional(),
});

/** Whole rupees, rounded first; zero, negative or missing means no budget; huge values clamp. */
export function normalizeBudget(raw: number | string | null | undefined): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const budget = Number(raw);
  if (Number.isNaN(budget)) throw new DomainError("INVALID_INPUT", "budget must be a number of rupees.");
  const rupees = Math.round(budget);
  return rupees <= 0 ? null : Math.min(rupees, MAX_BUDGET_INR);
}

export interface NormalizedProfile {
  diet: NonNullable<ReturnType<typeof parseDiet>>;
  allergens: ReturnType<typeof normalizeAllergens>["known"];
  untrackedAllergens: string[];
  city: (typeof CITIES)[number];
  budgetInr: number | null;
}

/** What a user who has not chosen food yet gets: no restriction, no budget, the default city. */
export function unsetProfile(): NormalizedProfile {
  return { diet: "nonveg", allergens: [], untrackedAllergens: [], city: DEFAULT_CITY, budgetInr: null };
}

/** The caps the "Add your own" allergy box shows. Eval tokens skip them: their body is a fixed contract. */
export function checkCustomAllergens(untracked: readonly string[]): void {
  if (untracked.length > CUSTOM_ALLERGENS_MAX) throw new DomainError("INVALID_INPUT", `Add at most ${CUSTOM_ALLERGENS_MAX} allergies of your own.`);
  if (untracked.some((a) => a.length > CUSTOM_ALLERGEN_MAX_LENGTH)) throw new DomainError("INVALID_INPUT", `Each allergy can be at most ${CUSTOM_ALLERGEN_MAX_LENGTH} letters.`);
}

export function normalizeProfile(input: z.infer<typeof EvalProfileInput>): NormalizedProfile {
  const diet = parseDiet(input.diet);
  if (!diet) {
    throw new DomainError("INVALID_INPUT", `Unknown diet "${input.diet}".`, { hint: 'Use one of "veg", "jain", "eggetarian", "nonveg".' });
  }
  // A missing city defaults to Bengaluru so a bare token request still works; diet has no safe default.
  const cityInput = input.city || DEFAULT_CITY;
  const city = parseCity(cityInput);
  if (!city) {
    throw new DomainError("INVALID_INPUT", `Twiggy does not deliver in "${cityInput}".`, { hint: `Supported cities: ${CITIES.join(", ")}.` });
  }
  const allergens = normalizeAllergens(typeof input.allergens === "string" ? input.allergens.split(",") : (input.allergens ?? []).filter((a): a is string => a !== null));
  return {
    diet,
    allergens: allergens.known,
    untrackedAllergens: allergens.unknown,
    city,
    budgetInr: normalizeBudget(input.budget),
  };
}

/** The profiles columns for a normalised profile and a resolved delivery point. One place, so signup, edit and test users cannot drift. */
export function profileRow(userId: string, profile: NormalizedProfile, location: ResolvedLocation, foodSet: boolean) {
  return {
    userId,
    diet: profile.diet,
    allergens: profile.allergens,
    untrackedAllergens: profile.untrackedAllergens,
    budgetInr: profile.budgetInr,
    city: location.city,
    addressLabel: location.label,
    addressLine: location.addressLine ?? null,
    lat: location.lat,
    lng: location.lng,
    h3Cell: location.h3Cell,
    ...(foodSet ? { foodSetAt: new Date() } : {}),
    updatedAt: new Date(),
  };
}

/** The user, their profile and an empty cart, in the caller's transaction so a failure leaves nothing behind. */
export async function createUserWithProfile(
  tx: Executor,
  user: { id: string; email?: string; passwordHash?: string; displayName?: string; isEval?: boolean },
  profile: NormalizedProfile,
  location: ResolvedLocation,
  foodSet: boolean,
): Promise<void> {
  await tx.insert(users).values({ id: user.id, email: user.email, passwordHash: user.passwordHash, displayName: user.displayName, isEval: user.isEval });
  await tx.insert(profiles).values(profileRow(user.id, profile, location, foodSet));
  await tx.insert(carts).values({ userId: user.id });
}

/** Creates a fresh test user at the city centre with the given profile, and returns an MCP bearer token. */
export async function createEvalUser(profile: NormalizedProfile): Promise<{ userId: string; token: string }> {
  const db = await getDb();
  const centre = await resolveLocation({ source: "centre" }, profile.city);
  const userId = randomId("usr", 16);
  const token = await db.transaction(async (tx) => {
    await createUserWithProfile(tx, { id: userId, isEval: true, displayName: "Test user" }, profile, { ...centre, label: `${profile.city} city centre (test address)` }, true);
    return issueApiToken(tx, userId, "eval", getConfig().evalTokenTtlMs);
  });
  return { userId, token: token.token };
}
