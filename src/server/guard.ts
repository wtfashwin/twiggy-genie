import { timingSafeEqual } from "node:crypto";

import { connection } from "next/server";

import { getConfig } from "./config";
import { DomainError } from "./errors";
import { errorResponse, json } from "./http";
import { authenticateRequest, crossSiteWrite, type Principal } from "./services/auth";

export function unauthorized(message = "Sign in first."): Response {
  return json({ error: { code: "UNAUTHORIZED", message } }, 401);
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
 * `sessionOnly` refuses API tokens, for account actions a token handed to an AI client must not
 * take (minting more tokens, changing the delivery address).
 */
export function authed<C = unknown>(fn: (principal: Principal, request: Request, ctx: C) => Promise<unknown>, opts: { sessionOnly?: boolean } = {}) {
  return async (request: Request, ctx = {} as C): Promise<Response> => {
    await connection(); // request time only: with Cache Components a GET handler would otherwise be prerendered at build
    try {
      const principal = await authenticateRequest(request);
      if (!principal) {
        if (crossSiteWrite(request)) throw new DomainError("FORBIDDEN", "This request must come from the Twiggy site.", { hint: "Use the Twiggy web app, or send an Authorization: Bearer token." });
        return unauthorized();
      }
      if (opts.sessionOnly && principal.via !== "session") {
        throw new DomainError("FORBIDDEN", "API tokens cannot do this. Sign in to the Twiggy web app.");
      }
      const out = await fn(principal, request, ctx);
      return out instanceof Response ? out : json(out);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
