import { connection } from "next/server";

import { getConfig } from "@/server/config";
import { json, MAX_BODY_BYTES, payloadTooLarge, rateLimited } from "@/server/http";
import { serveMcp, type McpPrincipal } from "@/server/mcp/handler";
import { hitRateLimit } from "@/server/services/telemetry";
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
  return { userId: verified.userId, client: verified.tokenId, token: match[1]! };
}

async function handle(request: Request): Promise<Response> {
  await connection(); // request time only, never prerendered at build
  // The SDK transport reads the whole body itself, so refuse a declared oversize one before it does.
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return withCors(json({ error: payloadTooLarge().toJSON() }, 413));
  }
  const principal = await authenticate(request);
  if (!principal) return withCors(unauthorized());
  const limit = await hitRateLimit(`mcp:${principal.client}`, getConfig().rateLimits.mcpToken);
  if (!limit.allowed) return withCors(rateLimited("Too many requests for this token. Slow down and retry.", limit.retryAfterSeconds));
  return withCors(await serveMcp(request, principal));
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

export { handle as GET, handle as POST, handle as DELETE };
