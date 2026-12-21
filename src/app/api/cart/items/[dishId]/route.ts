import * as z from "zod";

import { MAX_QTY_PER_LINE } from "@/core/constants";
import { authed } from "@/server/guard";
import { readJson } from "@/server/http";
import { updateCartItem } from "@/server/services/cart";

type Ctx = { params: Promise<{ dishId: string }> };
const SetQuantity = z.object({ quantity: z.number().int().min(0).max(MAX_QTY_PER_LINE) });

export const PATCH = authed<Ctx>(async ({ userId }, request, ctx) => {
  const { quantity } = SetQuantity.parse(await readJson(request));
  return updateCartItem(userId, { dishId: (await ctx.params).dishId, quantity });
});

export const DELETE = authed<Ctx>(async ({ userId }, _request, ctx) => updateCartItem(userId, { dishId: (await ctx.params).dishId, quantity: 0 }));
