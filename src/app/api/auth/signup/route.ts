import { clientIp, errorResponse, json, readJson } from "@/server/http";
import { SignupInput, sessionCookie, signUp } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export async function POST(request: Request): Promise<Response> {
  try {
    const limit = await hitRateLimit(`signup:${clientIp(request)}`, 10, 60_000);
    if (!limit.allowed) return json({ error: { code: "RATE_LIMITED", message: "Too many sign-ups. Try again soon." } }, 429);
    const { userId, session } = await signUp(SignupInput.parse(await readJson(request)));
    return json({ user_id: userId }, 201, { "set-cookie": sessionCookie(session) });
  } catch (error) {
    return errorResponse(error);
  }
}
