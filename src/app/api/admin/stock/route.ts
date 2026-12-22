import * as z from "zod";

import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";
import { safeEqual } from "@/server/guard";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { setDishStock } from "@/server/services/stock";
import { hitRateLimit } from "@/server/services/telemetry";

const StockInput = z.object({
  dish_id: z.string().min(1).max(40),
  sold_out: z.boolean(),
  note: z.string().max(200).optional(),
});

/**
 * Marks a dish sold out or back in stock. Off (404, as if the route did not exist) unless ADMIN_KEY is set;
 * then the x-admin-key header must match it. The limit runs before the key check so guessing is capped per IP.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const { secrets, rateLimits } = getConfig();
    if (!secrets.adminKey) throw new DomainError("NOT_FOUND", "Not found.");
    const limit = await hitRateLimit(`admin:${clientIp(request)}`, rateLimits.adminIp);
    if (!limit.allowed) return rateLimited("Too many admin requests from this address. Try again shortly.", limit.retryAfterSeconds);
    if (!safeEqual(request.headers.get("x-admin-key") ?? "", secrets.adminKey)) {
      throw new DomainError("FORBIDDEN", "Missing or wrong admin key.");
    }
    const input = StockInput.parse(await readJson(request));
    return json(await setDishStock({ dishId: input.dish_id, soldOut: input.sold_out, note: input.note }));
  } catch (error) {
    return errorResponse(error);
  }
}
