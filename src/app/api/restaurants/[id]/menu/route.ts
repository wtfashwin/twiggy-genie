import { authed } from "@/server/guard";
import { menuForUser } from "@/server/services/browse";

export const GET = authed<{ params: Promise<{ id: string }> }>(async ({ userId }, _request, ctx) => menuForUser(userId, (await ctx.params).id));
