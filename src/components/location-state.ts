import { outOfAreaMessage } from "@/core/out-of-area";
import { parseCoords } from "@/core/coords";
import { ADDRESS_LINE_COUNTER_FROM, ADDRESS_LINE_MAX, GEOLOCATION_TIMEOUT_MS, GEOLOCATION_WATCHDOG_MARGIN_MS, type City } from "@/core/constants";

/** What the user picked, in the shape the API takes as `location`. */
export type Pick =
  | { source: "centre" }
  | { source: "gps"; lat: number; lng: number }
  | { source: "pasted"; lat: number; lng: number }
  | { source: "search"; lat: number; lng: number; label: string };

/** Answer of POST /api/location/resolve. */
export type Reach =
  | { serviceable: true; city: City; restaurants_in_reach: number; nearest_restaurant?: { name: string; distance_km: number }; fastest_eta_min?: number }
  | { serviceable: false; nearest_city: City; distance_km: number; delivery_radius_km: number };

export type GeoFailure = "denied" | "unavailable" | "timeout";

export function reachLine(r: Reach): string {
  if (!r.serviceable) return outOfAreaMessage({ city: r.nearest_city, distanceKm: r.distance_km, radiusKm: r.delivery_radius_km });
  if (r.restaurants_in_reach === 0) return "No restaurants deliver here yet.";
  const parts = [r.restaurants_in_reach === 1 ? "1 restaurant delivers here." : `${r.restaurants_in_reach} restaurants deliver here.`];
  if (r.nearest_restaurant) parts.push(`Nearest: ${r.nearest_restaurant.name}, ${r.nearest_restaurant.distance_km} km.`);
  if (r.fastest_eta_min !== undefined) parts.push(`Fastest about ${r.fastest_eta_min} min.`);
  return parts.join(" ");
}

/** What stands where a number measured from the city centre would be: the centre is a sample address, not the user's spot. */
export const CENTRE_ASK = "Set your own place to see which restaurants deliver to you and how fast.";

/** True for a place the user chose themselves. The centre is never theirs, so nothing is measured from it. */
export const ownPlace = (pick: Pick | undefined): boolean => pick !== undefined && pick.source !== "centre";

/** The saved place's reach line: numbers only for the user's own place, the ask for the default centre. */
export function savedReachLine(deliver: { is_default: boolean; city: string }, pod: { restaurants_in_reach: number; nearest_restaurant?: { name: string; distance_km: number }; fastest_eta_min?: number } | undefined): string | undefined {
  if (deliver.is_default) return CENTRE_ASK;
  return pod && reachLine({ serviceable: true, city: deliver.city as City, ...pod });
}

/** Chat times run from the delivery place; for the default centre that is a sample address, and the note says so. */
export function sampleTimesNote(deliver: { is_default: boolean; city: string }): string | undefined {
  return deliver.is_default ? `Times are for the sample address in the middle of ${deliver.city}. Set your own place for real times.` : undefined;
}

/** The label the server will store for a pick. Shown before saving so the screen and the saved card agree. */
export function pickLabel(pick: Pick, city: string): string {
  if (pick.source === "search") return pick.label;
  if (pick.source === "gps") return `Current location, ${city}`;
  if (pick.source === "pasted") return `Pinned location, ${city}`;
  return `${city} city centre`;
}

/** `location` for the request body. Nothing picked means nothing sent, so the saved point is kept. */
export function pickBody(pick: Pick | undefined): { location?: Pick } {
  return pick ? { location: pick } : {};
}

export const COORDS_HELP = "Type latitude and longitude, like 12.9716, 77.5946.";

/** `keptLabel` is the earlier pick, which a bad paste leaves in place; the message says so. */
export const coordsHelp = (keptLabel?: string): string => (keptLabel ? `${COORDS_HELP} Your earlier choice, ${keptLabel}, is kept.` : COORDS_HELP);

export function coordsProblem(text: string, keptLabel?: string): string | undefined {
  return text.trim() === "" || parseCoords(text) ? undefined : coordsHelp(keptLabel);
}

/** GeolocationPositionError.code: 1 denied, 2 unavailable, 3 timeout. */
export function geoFailure(code: number): GeoFailure {
  return code === 1 ? "denied" : code === 3 ? "timeout" : "unavailable";
}

export function addressCounter(length: number): string | undefined {
  return length >= ADDRESS_LINE_COUNTER_FROM ? `${length} of ${ADDRESS_LINE_MAX}` : undefined;
}

export type SearchKeyAction = { kind: "none" } | { kind: "move"; active: number } | { kind: "close" } | { kind: "pick"; index: number } | { kind: "search" };

/** What a key does in the search box: arrows move through the results, Escape closes them, Enter picks the highlighted one or searches. */
export function searchKeyAction(key: string, count: number, active: number): SearchKeyAction {
  if (key === "ArrowDown" && count > 0) return { kind: "move", active: (active + 1) % count };
  if (key === "ArrowUp" && count > 0) return { kind: "move", active: (active - 1 + count) % count };
  if (key === "Escape" && count > 0) return { kind: "close" };
  if (key === "Enter") return active >= 0 && active < count ? { kind: "pick", index: active } : { kind: "search" };
  return { kind: "none" };
}

export type PositionResult = { ok: true; lat: number; lng: number } | { ok: false; failure: GeoFailure };

/**
 * Asks the browser for the position and answers `done` exactly once. The browser's own timeout does not
 * run while its permission prompt is open, so a timer ends the wait and a late browser answer is ignored.
 */
export function requestPosition(geo: { getCurrentPosition: Geolocation["getCurrentPosition"] }, done: (r: PositionResult) => void): void {
  let settled = false;
  const finish = (r: PositionResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(r);
  };
  const timer = setTimeout(() => finish({ ok: false, failure: "timeout" }), GEOLOCATION_TIMEOUT_MS + GEOLOCATION_WATCHDOG_MARGIN_MS);
  geo.getCurrentPosition(
    (p) => finish({ ok: true, lat: p.coords.latitude, lng: p.coords.longitude }),
    (err) => finish({ ok: false, failure: geoFailure(err.code) }),
    { timeout: GEOLOCATION_TIMEOUT_MS },
  );
}

/** Counts actions so only the newest may apply its late reply. `begin` starts one; `invalidate` cancels any still running. */
export function createLatest() {
  let n = 0;
  return { begin: () => ++n, invalidate: () => void n++, current: (token: number) => token === n };
}

export function searchFoundLine(count: number): string {
  return count === 1 ? "1 place found. Pick it." : `${count} places found. Pick one.`;
}

/** The "new place, saved when you tap Save" label. None while the pick is outside every delivery area: Save is held back then. */
export function pendingPickLabel(pick: Pick | undefined, city: string, blocked: boolean): string | undefined {
  return pick && !blocked ? pickLabel(pick, city) : undefined;
}

/** True when a group that was open has just closed, so focus can go back to the button that opened it. */
export const shouldRefocus = (wasOpen: boolean, isOpen: boolean): boolean => wasOpen && !isOpen;

/** Save stays held after the picker closes; only choosing another place lets it go (the picker then checks the new one). */
export function blockedAfterChange(blocked: boolean, patch: object): boolean {
  return "pick" in patch || "city" in patch ? false : blocked;
}

/**
 * Closing the picker while Save is held by an out-of-area pick drops that pick and goes back to the saved place,
 * so Save is never held by a choice the user can no longer see. Other edits (the address line) stay.
 */
export function closePickerForm<F extends { city: string; pick?: Pick }>(form: F, base: F, blocked: boolean): { form: F; dropped: boolean } {
  return blocked ? { form: { ...form, city: base.city, pick: base.pick }, dropped: true } : { form, dropped: false };
}

/** Which place lines show on the profile card. The open picker already says the new place and the reach, so they step aside. */
export function placeLines(v: { isDefault: boolean; open: boolean; pending: string | undefined }): { centreNote: boolean; pending: boolean } {
  return { centreNote: v.isDefault && !v.open && !v.pending, pending: !!v.pending && !v.open };
}
