import { withPrincipal } from "@/server/guard";
import { errorResponse, json } from "@/server/http";
import { revokeApiToken } from "@/server/services/tokens";

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return withPrincipal(request, async ({ userId }) => {
    try {
      const { id } = await ctx.params;
      const revoked = await revokeApiToken(userId, id);
      return revoked ? json({ revoked: true }) : json({ error: { code: "NOT_FOUND", message: "No such token." } }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  });
}
