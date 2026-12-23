import type { Catalogue } from "@/core/catalogue";
import type { City } from "@/core/constants";
import { resolveName } from "@/core/fuzzy";
import { buildMenu } from "@/core/menu";
import type { MenuResult, SearchResult } from "@/core/schemas";
import { buildSearchIndex, type SearchIndex } from "@/core/search-index";
import { searchCatalogue, type SearchFilters } from "@/core/search";
import { istHour, suggestDishes, type SuggestionLimits, type Suggestions } from "@/core/suggest";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { DomainError } from "@/server/errors";

import { getCatalogue } from "./catalogue";
import { loadUserContext, type UserContext } from "./context";
import { reachInCity } from "./location";
import { soldOutAmong } from "./stock";
import { currentWeather } from "./weather";

/** Every dish a search or suggestion can touch in one city: the ids to look up in one stock query. */
function cityDishIds(cat: Catalogue, city: City): string[] {
  return (cat.restaurantsByCity.get(city) ?? []).flatMap((r) => (cat.dishesByRestaurant.get(r.id) ?? []).map((d) => d.id));
}

/** Search in the user's city, with their diet and allergens always applied. */
export async function searchForUser(userId: string, filters: SearchFilters): Promise<SearchResult> {
  const db = await getDb();
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(db, userId)]);
  const [soldOut, reach] = await Promise.all([soldOutAmong(db, cityDishIds(cat, ctx.city)), reachInCity(ctx.searchUser.location, ctx.city)]);
  return searchCatalogue(cat, ctx.searchUser, filters, getConfig().rules, soldOut, reach);
}

/** Caps from the user's budget and this cart's limits; shared by suggestions and "can order" on usuals. */
export function suggestionLimits(ctx: UserContext): SuggestionLimits {
  const caps = [ctx.profile.budgetInr ?? undefined, ctx.constraints.maxTotalInr].filter((n) => n !== undefined);
  return { maxPriceInr: caps.length > 0 ? Math.min(...caps) : undefined, maxEtaMinutes: ctx.constraints.maxEtaMinutes };
}

/** Dishes for the current India hour and weather, within the user's budget and this cart's limits (see suggestDishes). */
export async function suggestForUser(userId: string, now = new Date()): Promise<Suggestions> {
  const db = await getDb();
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(db, userId)]);
  const [weather, soldOut] = await Promise.all([currentWeather(ctx.city), soldOutAmong(db, cityDishIds(cat, ctx.city))]);
  return suggestDishes(cat, ctx.searchUser, istHour(now), getConfig().rules, { ...suggestionLimits(ctx), soldOut }, 3, weather);
}

/** What this user can order now, for typeahead in the chat box. No model call. */
export async function searchIndexForUser(userId: string): Promise<SearchIndex> {
  const db = await getDb();
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(db, userId)]);
  const soldOut = await soldOutAmong(db, cityDishIds(cat, ctx.city));
  return buildSearchIndex(cat, ctx.searchUser, getConfig().rules, { ...suggestionLimits(ctx), soldOut });
}

/** A restaurant's menu for this user, by id (R001) or by a name that resolves unambiguously. */
export async function menuForUser(userId: string, restaurantIdOrName: string): Promise<MenuResult> {
  const db = await getDb();
  const [cat, ctx] = await Promise.all([getCatalogue(), loadUserContext(db, userId)]);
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
  const soldOut = await soldOutAmong(db, (cat.dishesByRestaurant.get(restaurant.id) ?? []).map((d) => d.id));
  return buildMenu(cat, ctx.searchUser, restaurant, getConfig().rules, soldOut);
}
