import * as z from "zod";

import { DomainError, HTTP_STATUS } from "./errors";

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
}

/**
 * Client address for rate limiting only. On Vercel the edge sets x-vercel-forwarded-for; elsewhere
 * a reverse proxy usually sets x-real-ip. Without a proxy these headers are client-controlled.
 */
export function clientIp(request: Request): string {
  const first = (name: string) => request.headers.get(name)?.split(",")[0]?.trim();
  return (process.env.VERCEL && first("x-vercel-forwarded-for")) || first("x-real-ip") || first("x-forwarded-for") || "local";
}

/** 429 with Retry-After, in the shared error shape. */
export function rateLimited(message: string, retryAfterSeconds: number, headers: Record<string, string> = {}): Response {
  return json({ error: { code: "RATE_LIMITED", message } }, 429, { "retry-after": String(Math.max(1, retryAfterSeconds)), ...headers });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof DomainError) {
    const wait = error.details.retry_after_seconds;
    return json({ error: error.toJSON() }, HTTP_STATUS[error.code], typeof wait === "number" ? { "retry-after": String(Math.max(1, wait)) } : {});
  }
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
