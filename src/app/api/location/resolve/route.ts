import * as z from "zod";

import { getConfig } from "@/server/config";
import { authed } from "@/server/guard";
import { json, rateLimited, readJson } from "@/server/http";
import { describePoint } from "@/server/services/location";
import { hitRateLimit } from "@/server/services/telemetry";

const Body = z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/**
 * What delivers to a point, for the live line under the location picker. POST so the coordinates stay out of
 * URLs and access logs. Signed-in web users only. The answer comes from memory: no third party, and nothing about the point is stored or logged.
 */
export const POST = authed(
  async ({ userId }, request) => {
    const limit = await hitRateLimit(`loc-resolve:${userId}`, getConfig().rateLimits.locationResolve);
    if (!limit.allowed) return rateLimited("Too many checks. Try again in a minute.", limit.retryAfterSeconds);
    return json(await describePoint(Body.parse(await readJson(request))));
  },
  { sessionOnly: true },
);
