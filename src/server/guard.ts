import { timingSafeEqual } from "node:crypto";

import { getConfig } from "./config";
import { errorResponse, json } from "./http";
import { authenticateRequest, type Principal } from "./services/auth";

export function unauthorized(message = "Sign in first."): Response {
  return json({ error: { code: "UNAUTHORIZED", message } }, 401);
}

/** Runs a handler for a signed-in caller, or answers 401. */
export async function withPrincipal(request: Request, handler: (principal: Principal) => Promise<Response>): Promise<Response> {
  const principal = await authenticateRequest(request);
  if (!principal) return unauthorized();
  return handler(principal);
}

/**
 * Test users come from the public /api/eval/token endpoint, so they may spend LLM credits
 * only when the eval runner presents EVAL_RUNNER_KEY. Without a key set, only local development allows it.
 */
export function evalRunnerAllowed(request: Request): boolean {
  const expected = getConfig().secrets.evalRunnerKey;
  if (!expected) return process.env.NODE_ENV !== "production";
  return safeEqual(request.headers.get("x-eval-key") ?? "", expected);
}

/** Constant-time string comparison for secrets. */
export function safeEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Wraps a REST handler: authenticates the caller, turns DomainErrors into JSON errors, and
 * serialises plain return values as 200 JSON. The user id always comes from authentication.
 */
export function authed<C = unknown>(fn: (principal: Principal, request: Request, ctx: C) => Promise<unknown>) {
  return async (request: Request, ctx: C): Promise<Response> => {
    try {
      const principal = await authenticateRequest(request);
      if (!principal) return unauthorized();
      const out = await fn(principal, request, ctx);
      return out instanceof Response ? out : json(out);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
