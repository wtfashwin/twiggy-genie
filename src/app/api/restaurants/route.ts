import * as z from "zod";

import { authed } from "@/server/guard";
import { searchForUser } from "@/server/services/browse";

const num = z.coerce.number().optional();
const Query = z.object({
  q: z.string().max(200).optional(),
  cuisine: z.string().max(40).optional(),
  veg: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  jain: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  max_price: num,
  min_rating: num,
  max_eta_minutes: num,
  min_spice: num,
  max_spice: num,
  sort: z.enum(["relevance", "rating", "price", "eta"]).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

/** GET /api/restaurants?q=&cuisine=&veg=&max_price=&min_rating=&max_eta_minutes=&sort=&limit= */
export const GET = authed(async ({ userId }, request) => {
  const { q, ...filters } = Query.parse(Object.fromEntries(new URL(request.url).searchParams));
  return searchForUser(userId, { query: q, ...filters });
});
