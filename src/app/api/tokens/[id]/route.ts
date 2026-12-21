import { DomainError } from "@/server/errors";
import { authed } from "@/server/guard";
import { revokeApiToken } from "@/server/services/tokens";

export const DELETE = authed<{ params: Promise<{ id: string }> }>(
  async ({ userId }, _request, ctx) => {
    if (!(await revokeApiToken(userId, (await ctx.params).id))) throw new DomainError("NOT_FOUND", "No such token.");
    return { revoked: true };
  },
  { sessionOnly: true },
);
