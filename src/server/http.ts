import * as z from "zod";

import { getConfig } from "./config";
import { DomainError, HTTP_STATUS } from "./errors";

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
}

/**
 * Client address for rate limiting only. Headers are client-controlled unless a proxy we trust sets them:
 * on Vercel the edge sets x-vercel-forwarded-for; elsewhere TRUST_PROXY=1 says a reverse proxy sets
 * x-real-ip or appends to x-forwarded-for (so its last entry is the one to believe). Otherwise every
 * caller shares the "local" bucket, which a spoofed header cannot escape.
 */
export function clientIp(request: Request): string {
  const header = (name: string) => request.headers.get(name)?.split(",").at(-1)?.trim();
  if (process.env.VERCEL) return header("x-vercel-forwarded-for") || "local";
  if (getConfig().trustProxy) return header("x-real-ip") || header("x-forwarded-for") || "local";
  return "local";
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

export const MAX_BODY_BYTES = 1024 * 1024;

export function payloadTooLarge(): DomainError {
  return new DomainError("PAYLOAD_TOO_LARGE", "The request body is too large. The limit is 1 MiB.");
}

/** The request with its body counted as it streams; `tripped()` says the cap cut it off. For readers we do not control. */
export function capBody(request: Request): { request: Request; tripped: () => boolean } {
  let size = 0;
  let over = false;
  if (!request.body) return { request, tripped: () => false };
  const body = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size <= MAX_BODY_BYTES) return controller.enqueue(chunk);
        over = true;
        controller.error(payloadTooLarge());
      },
    }),
  );
  // Rebuilt from its parts: new Request(request, init) throws on Next's NextRequest at run time
  // ("Cannot read private member #state"), so every authenticated /mcp call would fail with 500.
  const init = { method: request.method, headers: request.headers, body, signal: request.signal, duplex: "half" };
  return { request: new Request(request.url, init as RequestInit), tripped: () => over };
}

/**
 * Parses a JSON body of at most MAX_BODY_BYTES; a chunked body is counted as it streams in.
 * A zero-byte body is an error unless the caller passes `whenEmpty`.
 */
export async function readJson(request: Request, whenEmpty?: unknown): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw payloadTooLarge();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      size += r.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw payloadTooLarge();
      }
      chunks.push(r.value);
    }
  }
  if (size === 0 && whenEmpty !== undefined) return whenEmpty;
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new DomainError("INVALID_INPUT", "The request body must be JSON.");
  }
}
