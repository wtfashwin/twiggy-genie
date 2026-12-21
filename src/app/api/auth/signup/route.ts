import { getConfig } from "@/server/config";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { SignupInput, sessionCookie, signUp } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export async function POST(request: Request): Promise<Response> {
  try {
    const limit = await hitRateLimit(`signup:${clientIp(request)}`, getConfig().rateLimits.signupIp);
    if (!limit.allowed) return rateLimited("Too many sign-ups. Try again soon.", limit.retryAfterSeconds);
    const { userId, session } = await signUp(SignupInput.parse(await readJson(request)));
    return json({ user_id: userId }, 201, { "set-cookie": sessionCookie(session) });
  } catch (error) {
    return errorResponse(error);
  }
}
