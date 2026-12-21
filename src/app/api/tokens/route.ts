import * as z from "zod";

import { getDb } from "@/server/db/client";
import { withPrincipal } from "@/server/guard";
import { errorResponse, json, readJson } from "@/server/http";
import { issueApiToken, listApiTokens } from "@/server/services/tokens";

const CreateToken = z.object({ label: z.string().trim().min(1).max(60).default("MCP client") });

/** MCP bearer tokens for the signed-in user. The raw token is shown once, at creation. */
export async function GET(request: Request): Promise<Response> {
  return withPrincipal(request, async ({ userId }) => {
    try {
      return json({ tokens: await listApiTokens(userId) });
    } catch (error) {
      return errorResponse(error);
    }
  });
}

export async function POST(request: Request): Promise<Response> {
  return withPrincipal(request, async ({ userId }) => {
    try {
      const { label } = CreateToken.parse(await readJson(request));
      const created = await issueApiToken(await getDb(), userId, label);
      return json({ id: created.id, token: created.token, label }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });
}
