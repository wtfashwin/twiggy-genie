import * as z from "zod";

import { SEARCH } from "@/core/search";
import { DomainError } from "@/server/errors";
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
  max_price_band: opt(z.coerce.number().int().min(1).max(4)),
  // Same limits as the MCP tool: at most 10 items of at most 30 characters.
  exclude_allergens: opt(
    z
      .string()
      .max(400)
      .transform((v) => v.split(",").map((a) => a.trim()).filter(Boolean))
      .pipe(z.array(z.string().max(30)).max(10)),
  ),
  min_rating: opt(z.coerce.number().min(0).max(5)),
  max_eta_minutes: opt(z.coerce.number().int().positive()),
  min_spice: spice,
  max_spice: spice,
  sort: opt(z.enum(["relevance", "rating", "price", "eta"])),
  limit: opt(z.coerce.number().int().min(1).max(SEARCH.maxLimit)),
});

/**
 * GET /api/restaurants?q=&cuisine=&veg=&jain=&max_price=&max_price_band=&min_rating=&max_eta_minutes=&min_spice=&max_spice=&exclude_allergens=&sort=&limit=
 * A key that is not a filter is refused by name, so a typo never silently searches without the filter.
 */
export const GET = authed(async ({ userId }, request) => {
  const params = new URL(request.url).searchParams;
  const unknown = [...new Set(params.keys())].find((k) => !Object.hasOwn(Query.shape, k));
  if (unknown !== undefined) {
    throw new DomainError("INVALID_INPUT", `Unknown query key "${unknown.slice(0, 40)}".`, { hint: `Use only: ${Object.keys(Query.shape).join(", ")}.` });
  }
  const { q, exclude_allergens, ...filters } = Query.parse(Object.fromEntries(params));
  const excluded = exclude_allergens;
  // Added to the profile's allergens inside the search, never instead of them.
  return searchForUser(userId, { query: q, ...filters, ...(excluded?.length ? { exclude_allergens: excluded } : {}) });
});
