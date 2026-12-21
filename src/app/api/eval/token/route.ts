import { getConfig } from "@/server/config";
import { clientIp, errorResponse, json, rateLimited, readJson } from "@/server/http";
import { hitRateLimit } from "@/server/services/telemetry";
import { createEvalUser, EvalProfileInput, normalizeProfile } from "@/server/services/users";

/**
 * Grader contract: POST {"diet","allergens","city","budget"} → 200 {"token"}.
 * Creates a fresh user with that profile at the city centre; the token is an MCP bearer token valid for EVAL_TOKEN_TTL_DAYS (default 7).
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const limit = await hitRateLimit(`eval-token:${clientIp(request)}`, getConfig().rateLimits.evalTokenIp);
    if (!limit.allowed) return rateLimited("Too many test tokens from this address. Try again shortly.", limit.retryAfterSeconds);
    const profile = normalizeProfile(EvalProfileInput.parse(await readJson(request)));
    const { token } = await createEvalUser(profile);
    return json({ token });
  } catch (error) {
    return errorResponse(error);
  }
}
