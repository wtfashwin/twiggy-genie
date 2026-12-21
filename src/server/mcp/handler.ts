import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";

import { buildMcpServer } from "./server";

const handler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "string") throw new Error("MCP server built without an authenticated user");
  return buildMcpServer({ userId, client: authInfo?.clientId ?? "api" });
});

export interface McpPrincipal {
  userId: string;
  /** Who is calling: an API token id, or "genie" for Twiggy's own agent. Recorded in the tool-call log. */
  client: string;
  token?: string;
}

/**
 * Serves one MCP Streamable HTTP request for a caller that is already authenticated.
 * The /mcp route authenticates bearer tokens; Genie calls this in-process for its session user.
 * The user id reaches tool handlers only through authInfo, never through tool arguments.
 */
export function serveMcp(request: Request, principal: McpPrincipal): Promise<Response> {
  const authInfo: AuthInfo = {
    token: principal.token ?? "in-process",
    clientId: principal.client,
    scopes: ["twiggy"],
    extra: { userId: principal.userId },
  };
  return handler.fetch(request, { authInfo });
}
