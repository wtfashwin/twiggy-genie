import { eq } from "drizzle-orm";

import type { Allergen, City, Diet } from "@/core/constants";
import { stricterDiet } from "@/core/diet";
import type { LatLng } from "@/core/eta";
import type { SafetyProfile } from "@/core/guardrails";
import type { SearchUser } from "@/core/search";
import type { Executor } from "@/server/db/client";
import { carts, profiles, users, type CartConstraints } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { sha256Hex } from "@/server/ids";

import { isCentreDefault } from "./location";

export type ProfileRow = typeof profiles.$inferSelect;
export type CartRow = typeof carts.$inferSelect;

/** Everything a rule needs about the caller. The user id always comes from authentication, never from tool input. */
export interface UserContext {
  userId: string;
  /** A throwaway test user from /api/eval/token: its output stays as graders expect it. */
  isEval: boolean;
  profile: ProfileRow;
  /** The cart row as read with the profile; undefined until the user's first cart change. */
  cart: CartRow | undefined;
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

/** The `deliver_to` object every view shows. The address line is optional and omitted, never null. */
export function deliverTo(address: { label: string; city: City; addressLine?: string | null }) {
  return { label: address.label, city: address.city, ...(address.addressLine ? { address_line: address.addressLine } : {}) };
}

export function effectiveSafety(profile: ProfileRow, constraints: CartConstraints): { diet: Diet; allergens: Allergen[] } {
  const diet = constraints.diet ? stricterDiet(profile.diet, constraints.diet) : profile.diet;
  const allergens = [...new Set([...profile.allergens, ...(constraints.excludeAllergens ?? [])])];
  return { diet, allergens };
}

/**
 * Fingerprint of what a preview promised besides the cart: delivery address, the budget that
 * decides a second confirmation, and the safety profile. place_order refuses a confirmation
 * whose fingerprint no longer matches, so a profile edit after the preview forces a new one. For a group order,
 * `group` carries every member's safety profile, so a friend's edit forces a new preview too.
 */
export function contextFingerprint(ctx: UserContext, group?: unknown): string {
  const p = ctx.profile;
  const base = [p.city, p.lat, p.lng, p.addressLabel, p.addressLine, p.budgetInr ?? null, ctx.diet, [...ctx.allergens].sort(), [...p.untrackedAllergens].sort(), ctx.constraints];
  return sha256Hex(JSON.stringify(group === undefined ? base : [...base, group]));
}

/** One round trip: the profile and the cart row (constraints, version) together. */
export async function loadUserContext(ex: Executor, userId: string): Promise<UserContext> {
  const [row] = await ex.select({ profile: profiles, cart: carts, isEval: users.isEval }).from(profiles).innerJoin(users, eq(users.id, profiles.userId)).leftJoin(carts, eq(carts.userId, profiles.userId)).where(eq(profiles.userId, userId));
  if (!row) {
    throw new DomainError("PROFILE_MISSING", "This account has no profile yet.", {
      hint: "Ask the user to complete their profile (diet, allergens, city, address) in the Twiggy app.",
    });
  }
  const profile = row.profile;
  const cart = row.cart ?? undefined;
  const constraints = cart?.constraints ?? {};
  const { diet, allergens } = effectiveSafety(profile, constraints);
  const location = { lat: profile.lat, lng: profile.lng };
  // Read once, here, so the catalogue lookup is not hidden inside the object below.
  const sample = !row.isEval && (await isCentreDefault(location, profile.city));
  return {
    userId,
    isEval: row.isEval,
    profile,
    cart,
    constraints,
    city: profile.city,
    location,
    diet,
    allergens,
    safety: { diet, allergens, untracked: profile.untrackedAllergens },
    searchUser: { city: profile.city, location, diet, allergens, untracked: profile.untrackedAllergens, ...(sample ? { sample: true } : {}) },
  };
}
