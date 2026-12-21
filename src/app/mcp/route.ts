import { createMcpHandler } from "@modelcontextprotocol/server";
import type { AuthInfo } from "@modelcontextprotocol/server";

import { buildMcpServer } from "@/server/mcp/server";

export const maxDuration = 60;

const handler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "string") {
    // The route only calls fetch() with a verified authInfo, so this is unreachable.
    throw new Error("MCP server built without an authenticated user");
  }
  return buildMcpServer(userId);
});

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "unauthorized", message: "Send Authorization: Bearer <token>." }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": "Bearer" },
  });
}

// Spike-only verifier: a single static token from the environment.
// Replaced by database-backed tokens on Day 1.
function verifyBearer(request: Request): AuthInfo | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  const expected = process.env.MCP_DEV_TOKEN;
  if (!match || !expected || match[1] !== expected) return undefined;
  return { token: match[1], clientId: "spike", scopes: ["mcp"], extra: { userId: "spike-user" } };
}

async function handle(request: Request): Promise<Response> {
  const authInfo = verifyBearer(request);
  if (!authInfo) return unauthorized();
  return handler.fetch(request, { authInfo });
}

export { handle as GET, handle as POST, handle as DELETE };
