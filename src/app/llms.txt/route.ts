import { connection } from "next/server";

import { buildLlmsTxt } from "@/server/llms";
import { originFromHeaders } from "@/server/public-site";

/** Public, read-only guide for AI agents and crawlers. Holds no tokens, keys or user data. */
export async function GET(request: Request): Promise<Response> {
  await connection(); // request time: the origin comes from the request
  const body = await buildLlmsTxt(originFromHeaders(request.headers, request.url));
  return new Response(body, { headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300" } });
}
