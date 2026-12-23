import * as z from "zod";

import { authed } from "@/server/guard";
import { json, readJson } from "@/server/http";
import { placeOrder } from "@/server/services/checkout";
import { listOrders } from "@/server/services/orders";

const PlaceInput = z.strictObject({ confirmation_id: z.string().min(1).max(80), reconfirmed: z.boolean().optional() });

export const GET = authed(async ({ userId }) => ({ orders: await listOrders(userId) }));

/** Places an order. Needs a confirmation_id from POST /api/checkout/preview, exactly like the MCP place_order tool. */
export const POST = authed(async ({ userId }, request) => {
  const input = PlaceInput.parse(await readJson(request));
  return json(await placeOrder(userId, { confirmationId: input.confirmation_id, reconfirmed: input.reconfirmed }), 201);
});
