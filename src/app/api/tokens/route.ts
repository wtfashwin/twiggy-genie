import * as z from "zod";

import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { authed } from "@/server/guard";
import { json, readJson } from "@/server/http";
import { assertRoomForApiToken, issueApiToken, listApiTokens } from "@/server/services/tokens";

const CreateToken = z.strictObject({ label: z.string().trim().min(1).max(60).default("MCP client") });

/** MCP bearer tokens for the signed-in user (web session only, so a token cannot mint tokens). The raw token is shown once. */
export const GET = authed(async ({ userId }) => ({ tokens: await listApiTokens(userId), revoke_takes_effect_within_seconds: getConfig().tokenCache.ttlMs / 1000 }), { sessionOnly: true });

export const POST = authed(
  async ({ userId }, request) => {
    const { label } = CreateToken.parse(await readJson(request));
    await assertRoomForApiToken(userId);
    const created = await issueApiToken(await getDb(), userId, label);
    return json({ id: created.id, token: created.token, label }, 201);
  },
  { sessionOnly: true },
);
