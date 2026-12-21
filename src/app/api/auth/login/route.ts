import { clientIp, errorResponse, json, readJson } from "@/server/http";
import { LoginInput, logIn, sessionCookie } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export async function POST(request: Request): Promise<Response> {
  try {
    const input = LoginInput.parse(await readJson(request));
    const byIp = await hitRateLimit(`login-ip:${clientIp(request)}`, 30, 60_000);
    const byEmail = await hitRateLimit(`login-email:${input.email.trim().toLowerCase()}`, 10, 10 * 60_000);
    if (!byIp.allowed || !byEmail.allowed) {
      return json({ error: { code: "RATE_LIMITED", message: "Too many attempts. Try again in a few minutes." } }, 429);
    }
    const { userId, session } = await logIn(input);
    return json({ user_id: userId }, 200, { "set-cookie": sessionCookie(session) });
  } catch (error) {
    return errorResponse(error);
  }
}
