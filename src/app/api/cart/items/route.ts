import * as z from "zod";

import { MAX_QTY_PER_LINE } from "@/core/constants";
import { authed } from "@/server/guard";
import { readJson } from "@/server/http";
import { addToCart } from "@/server/services/cart";

const AddItem = z.object({
  dish_id: z.string().min(1).max(20),
  quantity: z.number().int().min(1).max(MAX_QTY_PER_LINE).default(1),
  replace_cart: z.boolean().optional(),
});

export const POST = authed(async ({ userId }, request) => {
  const input = AddItem.parse(await readJson(request));
  return addToCart(userId, { dishId: input.dish_id, quantity: input.quantity, replaceCart: input.replace_cart });
});
