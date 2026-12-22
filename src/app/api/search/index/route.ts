import { getConfig } from "@/server/config";
import { authed } from "@/server/guard";
import { rateLimited } from "@/server/http";
import { searchIndexForUser } from "@/server/services/browse";
import { hitRateLimit } from "@/server/services/telemetry";

/** GET /api/search/index: dishes, restaurants and cuisines this user can order now, for typeahead in the browser. No model call. */
export const GET = authed(async ({ userId }) => {
  const limit = await hitRateLimit(`search-index:${userId}`, getConfig().rateLimits.searchIndexUser);
  if (!limit.allowed) return rateLimited("Too many requests. Try again in a minute.", limit.retryAfterSeconds);
  return searchIndexForUser(userId);
});
