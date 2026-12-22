import { getConfig } from "@/server/config";
import { authed } from "@/server/guard";
import { rateLimited, readJson } from "@/server/http";
import { ChangePasswordInput, changePassword, readCookie, SESSION_COOKIE } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

/** Web session only. Counts every attempt that reaches the password check, right or wrong, so a stolen session cannot guess the current password. Input that fails validation never tests it, so it is free. */
export const POST = authed(
  async ({ userId }, request) => {
    const input = ChangePasswordInput.parse(await readJson(request));
    const limit = await hitRateLimit(`password-change:${userId}`, getConfig().rateLimits.passwordChangeUser);
    if (!limit.allowed) return rateLimited("Too many password changes. Try again later.", limit.retryAfterSeconds);
    await changePassword(userId, readCookie(request, SESSION_COOKIE), input);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  },
  { sessionOnly: true },
);
