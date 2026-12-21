import * as z from "zod";

import { authed } from "@/server/guard";
import { suggestForUser } from "@/server/services/browse";

/** The browser sends its own local hour, so the meal matches the user's clock, not the server's. */
const Query = z.object({ hour: z.string().regex(/^(?:[01]?\d|2[0-3])$/, "hour must be 0 to 23").transform(Number) });

/** GET /api/suggestions?hour=8: up to three safe dishes for this time of day. */
export const GET = authed(async ({ userId }, request) => {
  const { hour } = Query.parse(Object.fromEntries(new URL(request.url).searchParams));
  return suggestForUser(userId, hour);
});
