import * as z from "zod";

import { SEARCH } from "@/core/search";
import { authed } from "@/server/guard";
import { searchForUser } from "@/server/services/browse";

/** Query values arrive as strings; an empty one (`max_price=`) means "not set", never 0. Bounds match the MCP tool. */
const opt = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema.optional());
const flag = opt(z.enum(["true", "false"]).transform((v) => v === "true"));
const spice = opt(z.coerce.number().int().min(0).max(5));
const Query = z.object({
  q: opt(z.string().max(200)),
  cuisine: opt(z.string().max(40)),
  veg: flag,
  jain: flag,
  max_price: opt(z.coerce.number().positive()),
  min_rating: opt(z.coerce.number().min(0).max(5)),
  max_eta_minutes: opt(z.coerce.number().int().positive()),
  min_spice: spice,
  max_spice: spice,
  sort: opt(z.enum(["relevance", "rating", "price", "eta"])),
  limit: opt(z.coerce.number().int().min(1).max(SEARCH.maxLimit)),
});

/** GET /api/restaurants?q=&cuisine=&veg=&max_price=&min_rating=&max_eta_minutes=&sort=&limit= */
export const GET = authed(async ({ userId }, request) => {
  const { q, ...filters } = Query.parse(Object.fromEntries(new URL(request.url).searchParams));
  return searchForUser(userId, { query: q, ...filters });
});
