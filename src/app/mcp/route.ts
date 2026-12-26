import { connection } from "next/server";

import { getConfig } from "@/server/config";
import { capBody, clientIp, json, MAX_BODY_BYTES, payloadTooLarge, rateLimited } from "@/server/http";
import { originFromHeaders } from "@/server/public-site";
import { sseResponses } from "@/server/mcp/sse";
import { serveMcp, type McpPrincipal } from "@/server/mcp/handler";
import { hitRateLimit, peekRateLimit } from "@/server/services/telemetry";
import { verifyApiToken } from "@/server/services/tokens";

export const maxDuration = 60;

// Bearer tokens are explicit (no cookies), so any origin may call /mcp: browser-based MCP clients need this.
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version, www-authenticate, retry-after",
  "access-control-max-age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function unauthorized(): Response {
  // Plain Bearer challenge, deliberately without OAuth discovery metadata: clients such as Cursor
  // ignore configured headers when a server advertises OAuth.
  return new Response(
    JSON.stringify({ error: "unauthorized", message: "Send Authorization: Bearer <token>. Get a test token from POST /api/eval/token." }),
    { status: 401, headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="twiggy"' } },
  );
}

async function authenticate(request: Request): Promise<McpPrincipal | undefined> {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  if (!match) return undefined;
  const verified = await verifyApiToken(match[1]!);
  if (!verified) return undefined;
  return { userId: verified.userId, client: verified.tokenId, token: match[1]!, origin: originFromHeaders(request.headers, request.url) };
}

/**
 * The caller, or the 401 / 429 that turns them away. Failed authentications count against the client
 * address, and an address over that budget is refused before any token lookup; valid tokens never count.
 */
async function admit(request: Request): Promise<McpPrincipal | Response> {
  const failures = `mcp-auth-failure:${clientIp(request)}`;
  const rule = getConfig().rateLimits.mcpAuthFailureIp;
  const refused = await peekRateLimit(failures, rule);
  if (!refused.allowed) return rateLimited("Too many failed authentications. Check the token and retry later.", refused.retryAfterSeconds);
  const principal = await authenticate(request);
  if (!principal) {
    await hitRateLimit(failures, rule);
    return unauthorized();
  }
  const limit = await hitRateLimit(`mcp:${principal.client}`, getConfig().rateLimits.mcpToken);
  return limit.allowed ? principal : rateLimited("Too many requests for this token. Slow down and retry.", limit.retryAfterSeconds);
}

const SDK_ACCEPT = "application/json, text/event-stream";

/** True when the Accept header names server-sent events (text/event-stream or the text wildcard). A bare any-type wildcard does not count. */
function allowsSse(accept: string | null): boolean {
  return /(^|,)\s*text\/(event-stream|\*)\s*(;|,|$)/i.test(accept ?? "");
}

/**
 * The SDK's stateless leg answers 406 unless Accept lists both JSON and SSE. A client that cannot read
 * SSE still gets served: the SDK sees both types, and its one SSE reply becomes one plain JSON body.
 */
async function serveForAccept(request: Request, principal: McpPrincipal): Promise<Response> {
  const accept = request.headers.get("accept");
  if (request.method !== "POST" || (allowsSse(accept) && /application\/json/i.test(accept ?? ""))) return serveMcp(request, principal);
  const headers = new Headers(request.headers);
  headers.set("accept", SDK_ACCEPT);
  const parsed = request.clone().json().catch(() => undefined);
  const response = await serveMcp(new Request(request, { headers }), principal);
  if (allowsSse(accept) || !response.headers.get("content-type")?.includes("text/event-stream")) return response;
  const responses = sseResponses(await response.text());
  // A batch in gives an array out, even a batch of one.
  const isBatch = Array.isArray(await parsed);
  const out = new Headers(response.headers);
  out.set("content-type", "application/json");
  if (responses.length === 0) {
    // The SDK answered a request with nothing we can read: say so, instead of an empty 200.
    const error = { code: -32603, message: "The server produced no response for this request." };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error }), { status: 500, headers: out });
  }
  out.delete("content-length");
  return new Response(JSON.stringify(isBatch ? responses : responses[0]), { status: response.status, headers: out });
}

async function handle(request: Request): Promise<Response> {
  await connection(); // request time only, never prerendered at build
  // The SDK transport reads the whole body itself: refuse a declared oversize one here, and count chunked ones below.
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return withCors(json({ error: payloadTooLarge().toJSON() }, 413));
  }
  const gate = await admit(request).catch((error) => {
    console.error(error);
    return json({ error: { code: "SERVICE_UNAVAILABLE", message: "Twiggy could not check this token just now. Retry shortly." } }, 503, { "retry-after": "1" });
  });
  if (gate instanceof Response) return withCors(gate);
  const capped = capBody(request);
  const response = await serveForAccept(capped.request, gate).catch((error) => {
    if (capped.tripped()) return json({ error: payloadTooLarge().toJSON() }, 413);
    throw error;
  });
  return withCors(capped.tripped() ? json({ error: payloadTooLarge().toJSON() }, 413) : response);
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

export { handle as GET, handle as POST, handle as DELETE };
