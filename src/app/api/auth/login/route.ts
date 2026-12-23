import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";
import { sha256Hex } from "@/server/ids";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { assertNotBot } from "@/server/services/bot-check";
import { crossSiteBrowserRequest, LoginInput, logIn, sessionCookie } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export async function POST(request: Request): Promise<Response> {
  try {
    if (crossSiteBrowserRequest(request)) throw new DomainError("FORBIDDEN", "Cross-site request refused.");
    await assertNotBot();
    const input = LoginInput.parse(await readJson(request));
    const { loginIp, loginEmail } = getConfig().rateLimits;
    const byIp = await hitRateLimit(`login-ip:${clientIp(request)}`, loginIp);
    // A refused address stops here, so it does not keep spending the per-email budgets.
    if (!byIp.allowed) return rateLimited("Too many attempts. Try again in a few minutes.", byIp.retryAfterSeconds);
    // Keyed on email and IP so a stranger cannot burn a victim's budget; the per-email backstop (5x) still caps distributed guessing.
    const email = sha256Hex(input.email.trim().toLowerCase()).slice(0, 16);
    const byEmail = await hitRateLimit(`login-email:${sha256Hex(`${email}|${clientIp(request)}`).slice(0, 16)}`, loginEmail);
    const byEmailAll = await hitRateLimit(`login-email-all:${email}`, { ...loginEmail, limit: loginEmail.limit * 5 });
    const hits = [byIp, byEmail, byEmailAll];
    if (hits.some((h) => !h.allowed)) {
      return rateLimited("Too many attempts. Try again in a few minutes.", Math.max(...hits.map((h) => h.retryAfterSeconds)));
    }
    const { userId, session } = await logIn(input);
    return json({ user_id: userId }, 200, { "set-cookie": sessionCookie(session) });
  } catch (error) {
    return errorResponse(error);
  }
}
