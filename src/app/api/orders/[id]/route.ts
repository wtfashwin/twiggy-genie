import { authed } from "@/server/guard";
import { trackOrder } from "@/server/services/orders";

export const GET = authed<{ params: Promise<{ id: string }> }>(async ({ userId }, _request, ctx) => trackOrder(userId, (await ctx.params).id));
