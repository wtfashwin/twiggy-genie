import { eq } from "drizzle-orm";

import type { Allergen, City, Diet } from "@/core/constants";
import { stricterDiet } from "@/core/diet";
import type { LatLng } from "@/core/eta";
import type { SafetyProfile } from "@/core/guardrails";
import type { SearchUser } from "@/core/search";
import type { Executor } from "@/server/db/client";
import { carts, profiles, type CartConstraints } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { sha256Hex } from "@/server/ids";

export type ProfileRow = typeof profiles.$inferSelect;

/** Everything a rule needs about the caller. The user id always comes from authentication, never from tool input. */
export interface UserContext {
  userId: string;
  profile: ProfileRow;
  constraints: CartConstraints;
  city: City;
  location: LatLng;
  /** Profile diet tightened by any per-order constraint. */
  diet: Diet;
  /** Profile allergens plus any per-order exclusions. */
  allergens: Allergen[];
  safety: SafetyProfile;
  searchUser: SearchUser;
}

export function effectiveSafety(profile: ProfileRow, constraints: CartConstraints): { diet: Diet; allergens: Allergen[] } {
  const diet = constraints.diet ? stricterDiet(profile.diet, constraints.diet) : profile.diet;
  const allergens = [...new Set([...profile.allergens, ...(constraints.excludeAllergens ?? [])])];
  return { diet, allergens };
}

/**
 * Fingerprint of what a preview promised besides the cart: delivery address, the budget that
 * decides a second confirmation, and the safety profile. place_order refuses a confirmation
 * whose fingerprint no longer matches, so a profile edit after the preview forces a new one.
 */
export function contextFingerprint(ctx: UserContext): string {
  const p = ctx.profile;
  return sha256Hex(
    JSON.stringify([p.city, p.lat, p.lng, p.addressLabel, p.budgetInr ?? null, ctx.diet, [...ctx.allergens].sort(), [...p.untrackedAllergens].sort(), ctx.constraints]),
  );
}

export async function loadUserContext(ex: Executor, userId: string): Promise<UserContext> {
  const [profile] = await ex.select().from(profiles).where(eq(profiles.userId, userId));
  if (!profile) {
    throw new DomainError("PROFILE_MISSING", "This account has no profile yet.", {
      hint: "Ask the user to complete their profile (diet, allergens, city, address) in the Twiggy app.",
    });
  }
  const [cart] = await ex.select({ constraints: carts.constraints }).from(carts).where(eq(carts.userId, userId));
  const constraints = cart?.constraints ?? {};
  const { diet, allergens } = effectiveSafety(profile, constraints);
  const location = { lat: profile.lat, lng: profile.lng };
  return {
    userId,
    profile,
    constraints,
    city: profile.city,
    location,
    diet,
    allergens,
    safety: { diet, allergens },
    searchUser: { city: profile.city, location, diet, allergens },
  };
}
