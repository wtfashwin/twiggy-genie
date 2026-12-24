import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";

import { buildMcpServer } from "./server";

const handler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "string") throw new Error("MCP server built without an authenticated user");
  const origin = authInfo?.extra?.origin;
  return buildMcpServer({ userId, client: authInfo?.clientId ?? "api", ...(typeof origin === "string" ? { origin } : {}) });
});

/**
 * Some models (gpt-oss) send null for optional tool arguments they do not use. The advertised
 * schemas stay portable (no null unions), so null means "not given": drop null-valued top-level
 * arguments of tools/call before the SDK validates them. A required field sent as null is then
 * missing, and still fails validation.
 */
function dropNullArguments(message: unknown): unknown {
  if (Array.isArray(message)) return message.map(dropNullArguments);
  const params = (message as { method?: unknown; params?: { arguments?: unknown } } | null)?.params;
  if ((message as { method?: unknown } | null)?.method !== "tools/call" || !params?.arguments || typeof params.arguments !== "object") return message;
  const given = Object.entries(params.arguments).filter(([, value]) => value !== null);
  return { ...(message as object), params: { ...params, arguments: Object.fromEntries(given) } };
}

/** The request with nulls dropped from tool arguments. A body that is not JSON goes on unchanged, so the SDK answers with its own parse error. */
async function withoutNullArguments(request: Request): Promise<Request> {
  if (request.method !== "POST" || !request.body) return request;
  const text = await request.text();
  let body = text;
  try {
    body = JSON.stringify(dropNullArguments(JSON.parse(text)));
  } catch {}
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, { method: request.method, headers, body, signal: request.signal });
}

export interface McpPrincipal {
  userId: string;
  /** Who is calling: an API token id, or "genie" for Twiggy's own agent. Recorded in the tool-call log. */
  client: string;
  token?: string;
  /** The site's address, for links the tools hand out (a group order's join link). */
  origin?: string;
}

/**
 * Serves one MCP Streamable HTTP request for a caller that is already authenticated.
 * The /mcp route authenticates bearer tokens; Genie calls this in-process for its session user.
 * The user id reaches tool handlers only through authInfo, never through tool arguments.
 */
export async function serveMcp(request: Request, principal: McpPrincipal): Promise<Response> {
  const authInfo: AuthInfo = {
    token: principal.token ?? "in-process",
    clientId: principal.client,
    scopes: ["twiggy"],
    extra: { userId: principal.userId, ...(principal.origin ? { origin: principal.origin } : {}) },
  };
  return handler.fetch(await withoutNullArguments(request), { authInfo });
}
