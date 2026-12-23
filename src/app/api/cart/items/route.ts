import * as z from "zod";

import { authed } from "@/server/guard";
import { readJson } from "@/server/http";
import { addToCart } from "@/server/services/cart";

const AddItem = z.strictObject({
  dish_id: z.string().min(1).max(20),
  restaurant_id: z.string().min(1).max(80).optional(),
  quantity: z.number().int().min(1).default(1),
  replace_cart: z.boolean().optional(),
});

export const POST = authed(async ({ userId }, request) => {
  const input = AddItem.parse(await readJson(request));
  return addToCart(userId, { dishId: input.dish_id, restaurantId: input.restaurant_id, quantity: input.quantity, replaceCart: input.replace_cart });
});
