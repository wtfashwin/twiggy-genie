import { authed } from "@/server/guard";
import { suggestForUser } from "@/server/services/browse";

/** GET /api/suggestions: up to three safe dishes for the India hour and the city's weather. A client `hour` is ignored. */
export const GET = authed(async ({ userId }) => suggestForUser(userId));
