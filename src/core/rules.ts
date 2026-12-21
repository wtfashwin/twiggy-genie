/**
 * Business rules that decide what may be ordered and when. Core functions take
 * them as arguments, so they stay pure; the server builds them from validated
 * environment settings (src/server/config.ts). The defaults are the Twiggy brief's.
 */
export interface Rules {
  /** Orders above this total need a second, explicit confirmation. */
  highValueThresholdInr: number;
  /** How long a preview's confirmation id stays valid. */
  confirmationTtlSeconds: number;
  /** Most units of one dish in one cart. */
  maxQtyPerLine: number;
  /** Restaurants farther than this from the delivery address cannot deliver. */
  deliveryRadiusKm: number;
  /** Travel time per kilometre. 3 means 20 km/h city traffic. */
  travelMinutesPerKm: number;
}

export const DEFAULT_RULES: Readonly<Rules> = Object.freeze({
  highValueThresholdInr: 2000,
  confirmationTtlSeconds: 600,
  maxQtyPerLine: 50,
  deliveryRadiusKm: 15,
  travelMinutesPerKm: 3,
});
