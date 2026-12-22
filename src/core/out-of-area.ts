import type { City } from "./constants";

/**
 * The one sentence for a spot no restaurant reaches. The distance is from the user's own spot to the closest
 * restaurant, never to the city centre; the server and the location picker both say it with this.
 */
export function outOfAreaMessage(a: { city: City; distanceKm: number; radiusKm: number }): string {
  return `We do not deliver to this spot yet. The closest Twiggy restaurant is ${a.distanceKm} km away, in ${a.city}, and we deliver within ${a.radiusKm} km. Try another address, or look around ${a.city}'s menus with a sample address in the middle of the city.`;
}
