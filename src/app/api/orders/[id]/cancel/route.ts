import * as z from "zod";

import { authed } from "@/server/guard";
import { readJson } from "@/server/http";
import { cancelOrder } from "@/server/services/orders";

const CancelInput = z.strictObject({ reason: z.string().max(200).optional() });

export const POST = authed<{ params: Promise<{ id: string }> }>(async ({ userId }, request, ctx) => {
  const { reason } = CancelInput.parse(request.body === null || request.headers.get("content-length") === "0" ? {} : await readJson(request));
  return cancelOrder(userId, { orderId: (await ctx.params).id, reason });
});
