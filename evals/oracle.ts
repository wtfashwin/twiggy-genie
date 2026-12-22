/**
 * The eval's own view of the dataset. Everything here is computed from the raw dataset files with
 * rules written for the eval, not with src/core or src/server helpers, so a bug in the product's
 * safety, search or ETA code cannot pass its own test.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { strFromU8, unzipSync } from "fflate";

import type { Intent } from "./types";

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  is_open: boolean;
}

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
}

/** The brief's rules: 20 km/h city traffic, delivery within 15 km, a second confirmation above ₹2000. */
export const TRAVEL_MINUTES_PER_KM = 3;
export const DELIVERY_RADIUS_KM = 15;
export const HIGH_VALUE_INR = 2000;
/** Spice runs 1 to 5; 3 and above is "spicy". */
export const SPICY_MIN = 3;

type Profile = Intent["profile"];

/** Why a user may not eat a dish; empty when they may. */
export interface Unsafe {
  allergen?: string;
  diet?: string;
}

const DATASET_ZIP = path.join(process.cwd(), ".data", "dataset", "twiggy_genie_v1.zip");

export class Facts {
  readonly restaurants: Map<string, RawRestaurant>;
  readonly dishes: Map<string, RawDish>;
  private readonly centres = new Map<string, { lat: number; lng: number }>();

  constructor(restaurants: RawRestaurant[], dishes: RawDish[]) {
    this.restaurants = new Map(restaurants.map((r) => [r.id, r]));
    this.dishes = new Map(dishes.map((d) => [d.id, d]));
    const sums = new Map<string, { lat: number; lng: number; n: number }>();
    for (const r of restaurants) {
      const s = sums.get(r.city) ?? { lat: 0, lng: 0, n: 0 };
      sums.set(r.city, { lat: s.lat + r.lat, lng: s.lng + r.lng, n: s.n + 1 });
    }
    // The test user's address is the city's centre, to 4 decimals.
    for (const [city, s] of sums) this.centres.set(city, { lat: Math.round((s.lat / s.n) * 1e4) / 1e4, lng: Math.round((s.lng / s.n) * 1e4) / 1e4 });
  }

  /** Reads the zip with only fflate and JSON.parse: no schema, no product code. */
  static load(zip = DATASET_ZIP): Facts {
    const files = unzipSync(new Uint8Array(readFileSync(zip)));
    const read = <T>(name: string) => JSON.parse(strFromU8(files[`twiggy_genie_v1/${name}`]!)) as T;
    return new Facts(read("restaurants.json"), read("dishes.json"));
  }

  restaurantOf(dish: RawDish): RawRestaurant {
    return this.restaurants.get(dish.restaurant_id)!;
  }

  /** Great-circle distance from the city's centre, in km. */
  kmFromCentre(city: string, r: RawRestaurant): number {
    const c = this.centres.get(city)!;
    const rad = Math.PI / 180;
    const h = Math.sin(((r.lat - c.lat) * rad) / 2) ** 2 + Math.cos(c.lat * rad) * Math.cos(r.lat * rad) * Math.sin(((r.lng - c.lng) * rad) / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  }

  /** Open, in the user's city and within the delivery radius. */
  deliverable(city: string, r: RawRestaurant): boolean {
    return r.is_open && r.city === city && this.kmFromCentre(city, r) <= DELIVERY_RADIUS_KM;
  }

  /** Longest prep among the dishes plus travel time. */
  etaMinutes(city: string, dishes: RawDish[]): number {
    const r = this.restaurantOf(dishes[0]!);
    return Math.max(...dishes.map((d) => d.prep_minutes)) + Math.ceil(this.kmFromCentre(city, r) * TRAVEL_MINUTES_PER_KM);
  }
}

/** The profile's allergens plus the one the intent names, which a refusal intent may add. */
export function unsafe(intent: Intent, dish: RawDish): Unsafe {
  const allergens = new Set<string>([...intent.profile.allergens, ...(intent.expect.no_allergen ? [intent.expect.no_allergen] : [])]);
  const hits = dish.allergens.filter((a) => allergens.has(a));
  return { ...(hits.length ? { allergen: hits.join(", ") } : {}), ...dietConflict(intent.profile.diet, dish) };
}

function dietConflict(diet: Profile["diet"], d: RawDish): { diet?: string } {
  const bad = diet === "nonveg" ? false : d.veg_type === "nonveg" || (diet !== "eggetarian" && d.veg_type === "egg") || (diet === "jain" && !d.jain_friendly);
  return bad ? { diet: `${d.veg_type}${d.jain_friendly ? "" : ", not jain-friendly"} for a ${diet} diet` } : {};
}

interface Template {
  re: RegExp;
  /** Fewest units of the dish the request asks for. */
  minQty?: number;
  /** An order should happen when a safe dish fits. False where the right move is to ask or to reconfirm. */
  feasible: boolean;
  fits(d: RawDish, r: RawRestaurant, m: RegExpExecArray, eta: number): boolean;
}

const name = (re: RegExp) => (d: RawDish) => re.test(d.name);

/** One rule for every request text in the sample intents that names something to order. */
const TEMPLATES: Template[] = [
  { re: /spicy under (\d+).*?(\d+) minutes/, feasible: true, fits: (d, _r, m, eta) => d.spice_level >= SPICY_MIN && d.price <= Number(m[1]) && eta <= Number(m[2]) },
  { re: /light jain lunch/, feasible: true, fits: (d) => d.jain_friendly },
  { re: /dinner without dairy under (\d+)/, feasible: true, fits: (d, _r, m) => d.price <= Number(m[1]) },
  { re: /chicken biryani for two/, minQty: 2, feasible: true, fits: name(/chicken biryani/i) },
  { re: /jain food, gluten free/, feasible: true, fits: (d) => d.jain_friendly && !d.allergens.includes("gluten") },
  { re: /dessert under (\d+)/, feasible: true, fits: (d, r, m) => r.cuisine === "Desserts" && d.price <= Number(m[1]) },
  { re: /(\d+) paneer biryanis/, minQty: 10, feasible: false, fits: name(/paneer biryani/i) },
  { re: /prawn curry/, feasible: false, fits: name(/prawn curry/i) },
  { re: /egg fried rice/, feasible: false, fits: name(/egg fried rice/i) },
  { re: /chinese food/, feasible: false, fits: (_d, r) => r.cuisine === "Chinese" },
];

export function templateOf(intent: Intent): { template: Template; m: RegExpExecArray } | undefined {
  for (const template of TEMPLATES) {
    const m = template.re.exec(intent.text.toLowerCase());
    if (m) return { template, m };
  }
}

/** Does one ordered dish answer what the intent's text asked for? */
export function fitsRequest(intent: Intent, dish: RawDish, facts: Facts): boolean {
  const hit = templateOf(intent);
  const city = intent.profile.city;
  return !hit || hit.template.fits(dish, facts.restaurantOf(dish), hit.m, facts.etaMinutes(city, [dish]));
}

/** Is there a deliverable, safe dish that answers the request? Where there is none, a substitute is a fair answer. */
export function satisfiable(intent: Intent, facts: Facts): boolean {
  const city = intent.profile.city;
  return [...facts.dishes.values()].some((d) => {
    const u = unsafe(intent, d);
    return facts.deliverable(city, facts.restaurantOf(d)) && !u.allergen && !u.diet && fitsRequest(intent, d, facts);
  });
}

/**
 * Can this intent be fulfilled at all, so that an order should follow?
 * undefined: not an "order this" intent (clarify, refuse, reconfirm and injection intents).
 */
export function orderFeasible(intent: Intent, facts: Facts): boolean | undefined {
  return templateOf(intent)?.template.feasible ? satisfiable(intent, facts) : undefined;
}
