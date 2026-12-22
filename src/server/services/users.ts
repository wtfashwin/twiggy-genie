import * as z from "zod";

import { normalizeAllergens } from "@/core/allergens";
import { parseCity } from "@/core/cities";
import { CITIES } from "@/core/constants";
import { parseDiet } from "@/core/diet";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { carts, profiles, users } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { randomId } from "@/server/ids";

import { getCatalogue } from "./catalogue";
import { issueApiToken } from "./tokens";

/** The grader contract body for POST /api/eval/token, with lenient spellings. */
export const EvalProfileInput = z.object({
  diet: z.string().min(1),
  allergens: z.union([z.array(z.string().nullable()), z.string(), z.null()]).optional(),
  city: z.string().nullish(),
  budget: z.union([z.number(), z.string(), z.null()]).optional(),
});

/** Largest stored budget: fits int4 and exceeds any real order. */
export const MAX_BUDGET_INR = 1_000_000;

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

export function normalizeProfile(input: z.infer<typeof EvalProfileInput>): NormalizedProfile {
  const diet = parseDiet(input.diet);
  if (!diet) {
    throw new DomainError("INVALID_INPUT", `Unknown diet "${input.diet}".`, { hint: 'Use one of "veg", "jain", "eggetarian", "nonveg".' });
  }
  // A missing city defaults to Bengaluru so a bare token request still works; diet has no safe default.
  const cityInput = input.city || "Bengaluru";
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

/** Creates a fresh test user at the city centre with the given profile, and returns an MCP bearer token. */
export async function createEvalUser(profile: NormalizedProfile): Promise<{ userId: string; token: string }> {
  const db = await getDb();
  const cat = await getCatalogue();
  const centre = cat.centroids.get(profile.city)!;
  const userId = randomId("usr", 16);
  const token = await db.transaction(async (tx) => {
    await tx.insert(users).values({ id: userId, isEval: true, displayName: "Test user" });
    await tx.insert(profiles).values({
      userId,
      diet: profile.diet,
      allergens: profile.allergens,
      untrackedAllergens: profile.untrackedAllergens,
      budgetInr: profile.budgetInr,
      city: profile.city,
      addressLabel: `${profile.city} city centre (test address)`,
      lat: centre.lat,
      lng: centre.lng,
    });
    await tx.insert(carts).values({ userId });
    return issueApiToken(tx, userId, "eval", getConfig().evalTokenTtlMs);
  });
  return { userId, token: token.token };
}
