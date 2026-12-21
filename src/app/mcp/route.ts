import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";

import { buildMcpServer } from "@/server/mcp/server";
import { verifyApiToken } from "@/server/services/tokens";

export const maxDuration = 60;

const handler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "string") throw new Error("MCP server built without an authenticated user");
  return buildMcpServer({ userId, client: authInfo?.clientId ?? "api" });
});

// Bearer tokens are explicit (no cookies), so any origin may call /mcp: browser-based MCP clients need this.
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version, www-authenticate",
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

async function authenticate(request: Request): Promise<AuthInfo | undefined> {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  if (!match) return undefined;
  const verified = await verifyApiToken(match[1]!);
  if (!verified) return undefined;
  return { token: match[1]!, clientId: verified.tokenId, scopes: ["twiggy"], extra: { userId: verified.userId } };
}

async function handle(request: Request): Promise<Response> {
  const authInfo = await authenticate(request);
  if (!authInfo) return withCors(unauthorized());
  return withCors(await handler.fetch(request, { authInfo }));
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

export { handle as GET, handle as POST, handle as DELETE };
