import * as z from "zod";

import { DomainError, HTTP_STATUS } from "./errors";

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
}

/** First hop of X-Forwarded-For (set by Vercel), for rate limiting only. */
export function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
}

export function errorResponse(error: unknown): Response {
  if (error instanceof DomainError) return json({ error: error.toJSON() }, HTTP_STATUS[error.code]);
  if (error instanceof z.ZodError) {
    const issues = error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
    return json({ error: { code: "INVALID_INPUT", message: issues.join("; ") } }, 400);
  }
  console.error(error);
  return json({ error: { code: "INTERNAL", message: "Something went wrong on Twiggy's side." } }, 500);
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DomainError("INVALID_INPUT", "The request body must be JSON.");
  }
}
