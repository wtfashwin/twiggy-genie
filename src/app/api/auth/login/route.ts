import { getConfig } from "@/server/config";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { LoginInput, logIn, sessionCookie } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export async function POST(request: Request): Promise<Response> {
  try {
    const input = LoginInput.parse(await readJson(request));
    const { loginIp, loginEmail } = getConfig().rateLimits;
    const byIp = await hitRateLimit(`login-ip:${clientIp(request)}`, loginIp);
    const byEmail = await hitRateLimit(`login-email:${input.email.trim().toLowerCase()}`, loginEmail);
    if (!byIp.allowed || !byEmail.allowed) {
      return rateLimited("Too many attempts. Try again in a few minutes.", Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds));
    }
    const { userId, session } = await logIn(input);
    return json({ user_id: userId }, 200, { "set-cookie": sessionCookie(session) });
  } catch (error) {
    return errorResponse(error);
  }
}
