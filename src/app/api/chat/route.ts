import { createUIMessageStreamResponse, type UIMessage } from "ai";

import { genieTurn } from "@/server/agent/genie";
import { allowedModelIds } from "@/server/agent/models";
import { errorResponse, json, readJson } from "@/server/http";
import { evalRunnerAllowed } from "@/server/guard";
import { authenticateRequest } from "@/server/services/auth";
import { hitRateLimit } from "@/server/services/telemetry";

export const maxDuration = 120;

/** Genie chat turn. Body: { messages: UIMessage[], model?: string }. Streams a UI message stream. */
export async function POST(request: Request): Promise<Response> {
  try {
    const principal = await authenticateRequest(request);
    if (!principal) return json({ error: { code: "UNAUTHORIZED", message: "Sign in to chat with Genie." } }, 401);
    if (principal.isEval && !evalRunnerAllowed(request)) {
      return json({ error: { code: "FORBIDDEN", message: "Test users can chat with Genie only through the eval runner." } }, 403);
    }
    // Per-user and global caps keep LLM spend bounded.
    const limit = await hitRateLimit(`chat:${principal.userId}`, 40, 10 * 60 * 1000);
    const global = await hitRateLimit("chat:global", Number(process.env.CHAT_GLOBAL_LIMIT_PER_HOUR ?? 1500), 60 * 60 * 1000);
    if (!limit.allowed || !global.allowed) {
      return json({ error: { code: "RATE_LIMITED", message: "Too many messages. Try again in a few minutes." } }, 429, {
        "retry-after": String(limit.retryAfterSeconds),
      });
    }
    const body = (await readJson(request)) as { messages?: UIMessage[]; model?: string };
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return json({ error: { code: "INVALID_INPUT", message: "messages must be a non-empty array" } }, 400);
    }
    const modelId = body.model && allowedModelIds().includes(body.model) ? body.model : undefined;
    const stream = await genieTurn({ userId: principal.userId, messages: body.messages, modelId, abortSignal: request.signal });
    return createUIMessageStreamResponse({ stream });
  } catch (error) {
    return errorResponse(error);
  }
}
