import * as z from "zod";

import { parseCity } from "@/core/cities";
import { SEARCH_QUERY_MAX, SEARCH_QUERY_MIN } from "@/core/constants";
import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";
import { authed } from "@/server/guard";
import { json, rateLimited, readJson } from "@/server/http";
import { isCached } from "@/server/services/geocoder";
import { searchArea } from "@/server/services/location";
import { hitRateLimit } from "@/server/services/telemetry";

const Body = z.strictObject({ q: z.string().trim().min(SEARCH_QUERY_MIN).max(SEARCH_QUERY_MAX), city: z.string().min(1) });

const ATTRIBUTION = "Search by Photon. Map data © OpenStreetMap contributors.";

/**
 * Typed place search, one provider call per submit. Signed-in web users only (the profile page is the one caller),
 * so it is limited per user and, because the provider's free service is shared, in total. A provider failure is a
 * normal answer (200, provider_ok false), never a 5xx.
 */
export const POST = authed(
  async ({ userId }, request) => {
    const { rateLimits } = getConfig();
    const body = Body.parse(await readJson(request));
    const city = parseCity(body.city);
    if (!city) throw new DomainError("INVALID_INPUT", `Twiggy does not deliver in "${body.city}".`);
    const mine = await hitRateLimit(`loc-search:${userId}`, rateLimits.locationSearchUser);
    if (!mine.allowed) return rateLimited("Too many searches. Try again in a minute.", mine.retryAfterSeconds);
    // The shared allowance protects the provider, so an answer already in memory does not spend it.
    if (!isCached(body.q, city)) {
      const all = await hitRateLimit("loc-search:all", rateLimits.locationSearchGlobal);
      if (!all.allowed) return rateLimited("Search is busy. Try again in a minute, or use a sample address.", all.retryAfterSeconds);
    }
    const { results, providerOk } = await searchArea(body.q, city);
    return json({ results, attribution: ATTRIBUTION, provider_ok: providerOk });
  },
  { sessionOnly: true },
);
