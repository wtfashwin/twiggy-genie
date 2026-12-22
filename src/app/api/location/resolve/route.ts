import * as z from "zod";

import { getConfig } from "@/server/config";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { authenticateRequest } from "@/server/services/auth";
import { describePoint } from "@/server/services/location";
import { hitRateLimit } from "@/server/services/telemetry";

const Body = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/**
 * What delivers to a point, for the live line under the location picker. POST so the coordinates stay out of
 * URLs and access logs. The answer comes from memory: no third party, and nothing about the point is stored or logged.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const who = (await authenticateRequest(request))?.userId ?? clientIp(request);
    const limit = await hitRateLimit(`loc-resolve:${who}`, getConfig().rateLimits.locationResolve);
    if (!limit.allowed) return rateLimited("Too many checks. Try again in a minute.", limit.retryAfterSeconds);
    return json(await describePoint(Body.parse(await readJson(request))));
  } catch (error) {
    return errorResponse(error);
  }
}
