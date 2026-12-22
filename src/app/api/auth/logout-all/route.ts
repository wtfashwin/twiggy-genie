import { getConfig } from "@/server/config";
import { authed } from "@/server/guard";
import { json, rateLimited } from "@/server/http";
import { clearedSessionCookie, logOutEverywhere } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

/** Ends every web session. API tokens stay valid: they are revoked one by one on the tokens page. */
export const POST = authed(
  async ({ userId }) => {
    const limit = await hitRateLimit(`logout-all:${userId}`, getConfig().rateLimits.logoutAllUser);
    if (!limit.allowed) return rateLimited("Too many requests. Try again later.", limit.retryAfterSeconds);
    await logOutEverywhere(userId);
    return json({ ok: true, api_tokens_kept: true }, 200, { "set-cookie": clearedSessionCookie() });
  },
  { sessionOnly: true },
);
