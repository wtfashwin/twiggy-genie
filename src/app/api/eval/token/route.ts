import { config } from "@/server/config";
import { clientIp, errorResponse, json, readJson } from "@/server/http";
import { hitRateLimit } from "@/server/services/telemetry";
import { createEvalUser, EvalProfileInput, normalizeProfile } from "@/server/services/users";

/**
 * Grader contract: POST {"diet","allergens","city","budget"} → 200 {"token"}.
 * Creates a fresh user with that profile at the city centre; the token is an MCP bearer token valid for 7 days.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const limit = await hitRateLimit(`eval-token:${clientIp(request)}`, config.evalTokenRateLimitPerMinute, 60_000);
    if (!limit.allowed) {
      return json({ error: { code: "RATE_LIMITED", message: "Too many test tokens from this address. Try again shortly." } }, 429, {
        "retry-after": String(limit.retryAfterSeconds),
      });
    }
    const profile = normalizeProfile(EvalProfileInput.parse(await readJson(request)));
    const { token } = await createEvalUser(profile);
    return json({ token });
  } catch (error) {
    return errorResponse(error);
  }
}
