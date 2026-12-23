import { normalizeEmail } from "@/core/email";
import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";
import { sha256Hex } from "@/server/ids";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { assertNotBot } from "@/server/services/bot-check";
import { checkEmailDomain } from "@/server/services/email-check";
import { crossSiteBrowserRequest, SignupInput, sessionCookie, signUp } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export async function POST(request: Request): Promise<Response> {
  try {
    if (crossSiteBrowserRequest(request)) throw new DomainError("FORBIDDEN", "Cross-site request refused.");
    await assertNotBot();
    const limit = await hitRateLimit(`signup:${clientIp(request)}`, getConfig().rateLimits.signupIp);
    if (!limit.allowed) return rateLimited("Too many sign-ups. Try again soon.", limit.retryAfterSeconds);
    const input = SignupInput.parse(await readJson(request));
    // Caps repeated tries at one address (guessing which emails exist) however many IPs they come from.
    const byEmail = await hitRateLimit(`signup-email:${sha256Hex(normalizeEmail(input.email)).slice(0, 16)}`, getConfig().rateLimits.signupEmail);
    if (!byEmail.allowed) return rateLimited("Too many sign-up attempts for this email. Try again later.", byEmail.retryAfterSeconds);
    await checkEmailDomain(input.email);
    const { userId, session } = await signUp(input);
    return json({ user_id: userId }, 201, { "set-cookie": sessionCookie(session) });
  } catch (error) {
    return errorResponse(error);
  }
}
