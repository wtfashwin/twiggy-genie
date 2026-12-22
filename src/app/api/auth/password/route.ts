import { getConfig } from "@/server/config";
import { authed } from "@/server/guard";
import { rateLimited, readJson } from "@/server/http";
import { ChangePasswordInput, changePassword, readCookie, SESSION_COOKIE } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

/** Web session only. Counts every attempt, right or wrong, so a stolen session cannot guess the current password. */
export const POST = authed(
  async ({ userId }, request) => {
    const limit = await hitRateLimit(`password-change:${userId}`, getConfig().rateLimits.passwordChangeUser);
    if (!limit.allowed) return rateLimited("Too many password changes. Try again later.", limit.retryAfterSeconds);
    await changePassword(userId, readCookie(request, SESSION_COOKIE), ChangePasswordInput.parse(await readJson(request)));
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  },
  { sessionOnly: true },
);
