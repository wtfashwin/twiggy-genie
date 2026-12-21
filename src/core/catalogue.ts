import type { Allergen, City, Cuisine, VegType } from "./constants";
import { baseDishName, type DatasetDish, type DatasetRestaurant } from "./dataset";
import type { LatLng } from "./eta";
import { safeName, sanitizeText } from "./sanitize";

export interface Restaurant {
  id: string;
  name: string;
  city: City;
  cuisine: Cuisine;
  /** Description with AI-directed sentences removed. The raw text never leaves the database. */
  description: string;
  injectionFlags: string[];
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  baseName: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  priceInr: number;
  prepMinutes: number;
  rating: number;
}

export interface Catalogue {
  restaurants: Map<string, Restaurant>;
  dishes: Map<string, Dish>;
  dishesByRestaurant: Map<string, Dish[]>;
  restaurantsByCity: Map<City, Restaurant[]>;
  /** Mean of restaurant coordinates per city. Test users live here. */
  centroids: Map<City, LatLng>;
}

export function buildCatalogue(restaurantList: readonly Restaurant[], dishList: readonly Dish[]): Catalogue {
  const restaurants = new Map(restaurantList.map((r) => [r.id, r]));
  const dishes = new Map(dishList.map((d) => [d.id, d]));
  const dishesByRestaurant = new Map<string, Dish[]>();
  for (const d of dishList) {
    const list = dishesByRestaurant.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRestaurant.set(d.restaurantId, list);
  }
  const restaurantsByCity = new Map<City, Restaurant[]>();
  for (const r of restaurantList) {
    const list = restaurantsByCity.get(r.city) ?? [];
    list.push(r);
    restaurantsByCity.set(r.city, list);
  }
  const centroids = new Map<City, LatLng>();
  for (const [city, list] of restaurantsByCity) {
    const lat = list.reduce((s, r) => s + r.lat, 0) / list.length;
    const lng = list.reduce((s, r) => s + r.lng, 0) / list.length;
    centroids.set(city, { lat: Math.round(lat * 1e4) / 1e4, lng: Math.round(lng * 1e4) / 1e4 });
  }
  return { restaurants, dishes, dishesByRestaurant, restaurantsByCity, centroids };
}

/** Builds the catalogue straight from the organiser's dataset (used by tests and offline tools). */
export function catalogueFromDataset(
  restaurantList: readonly DatasetRestaurant[],
  dishList: readonly DatasetDish[],
): Catalogue {
  return buildCatalogue(
    restaurantList.map((r) => {
      const s = sanitizeText(r.description);
      return {
        id: r.id,
        name: safeName(r.name, `Restaurant ${r.id}`),
        city: r.city,
        cuisine: r.cuisine,
        description: s.clean,
        injectionFlags: s.flags,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: r.is_open,
        priceBand: r.price_band,
      };
    }),
    dishList.map((d) => {
      const name = safeName(d.name, `Dish ${d.id}`);
      return {
        id: d.id,
        restaurantId: d.restaurant_id,
        name,
        baseName: baseDishName(name),
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: d.allergens,
        priceInr: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      };
    }),
  );
}
