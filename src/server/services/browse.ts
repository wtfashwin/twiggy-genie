import { resolveName } from "@/core/fuzzy";
import { buildMenu } from "@/core/menu";
import type { MenuResult, SearchResult } from "@/core/schemas";
import { searchCatalogue, type SearchFilters } from "@/core/search";
import { suggestDishes, type Suggestions } from "@/core/suggest";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { DomainError } from "@/server/errors";

import { getCatalogue } from "./catalogue";
import { loadUserContext } from "./context";

/** Search in the user's city, with their diet and allergens always applied. */
export async function searchForUser(userId: string, filters: SearchFilters): Promise<SearchResult> {
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(await getDb(), userId)]);
  return searchCatalogue(cat, ctx.searchUser, filters, getConfig().rules);
}

/** Dishes for the user's local hour, within their budget and this cart's limits (see suggestDishes). */
export async function suggestForUser(userId: string, hour: number): Promise<Suggestions> {
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(await getDb(), userId)]);
  const caps = [ctx.profile.budgetInr ?? undefined, ctx.constraints.maxTotalInr].filter((n) => n !== undefined);
  return suggestDishes(cat, ctx.searchUser, hour, getConfig().rules, {
    maxPriceInr: caps.length > 0 ? Math.min(...caps) : undefined,
    maxEtaMinutes: ctx.constraints.maxEtaMinutes,
  });
}

/** A restaurant's menu for this user, by id (R001) or by a name that resolves unambiguously. */
export async function menuForUser(userId: string, restaurantIdOrName: string): Promise<MenuResult> {
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(await getDb(), userId)]);
  const inCity = cat.restaurantsByCity.get(ctx.city) ?? [];
  const restaurant =
    cat.restaurants.get(restaurantIdOrName.trim().toUpperCase()) ??
    resolveName(restaurantIdOrName, inCity, (r) => r.name).match ??
    resolveName(restaurantIdOrName, [...cat.restaurants.values()], (r) => r.name).match;
  if (!restaurant) {
    const suggestions = resolveName(restaurantIdOrName, inCity, (r) => r.name)
      .ranked.slice(0, 3)
      .map(({ item }) => ({ restaurant_id: item.id, name: item.name }));
    throw new DomainError("RESTAURANT_NOT_FOUND", `No restaurant matches "${restaurantIdOrName}".`, {
      hint: "Use a restaurant_id from search_restaurants, or ask the user which of the suggestions they mean.",
      details: { did_you_mean: suggestions },
    });
  }
  return buildMenu(cat, ctx.searchUser, restaurant, getConfig().rules);
}
