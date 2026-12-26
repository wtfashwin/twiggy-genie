import { createUIMessageStreamResponse, type UIMessage } from "ai";

import { genieTurn } from "@/server/agent/genie";
import { allowedModelIds } from "@/server/agent/models";
import { MAX_ASSISTANT_MESSAGE_CHARS, MAX_CHAT_MESSAGES, MAX_USER_MESSAGE_CHARS } from "@/server/agent/policy";
import { getConfig } from "@/server/config";
import { errorResponse, json, rateLimited, readJson } from "@/server/http";
import { evalRunnerAllowed } from "@/server/guard";
import { originFromHeaders } from "@/server/public-site";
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
    const body = (await readJson(request)) as { messages?: UIMessage[]; model?: string } | null;
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      return json({ error: { code: "INVALID_INPUT", message: "messages must be a non-empty array" } }, 400);
    }
    const messages = body.messages.slice(-MAX_CHAT_MESSAGES);
    if (messages.some((m) => !Array.isArray(m?.parts))) {
      return json({ error: { code: "INVALID_INPUT", message: "Every message needs a parts array." } }, 400);
    }
    // The agent reads part.type and part.text on every part, so a part that lacks them must stop here, not as a 500.
    const wellFormed = (p: { type?: unknown; text?: unknown } | null) => typeof p?.type === "string" && (p.type !== "text" || typeof p.text === "string");
    if (messages.some((m) => !m.parts.every(wellFormed))) {
      return json({ error: { code: "INVALID_INPUT", message: "Every part needs a type, and a text part needs text." } }, 400);
    }
    // The chat UI sends only user and assistant turns; a system turn from a client would reach the model as instructions.
    if (messages.some((m) => m.role !== "user" && m.role !== "assistant")) {
      return json({ error: { code: "INVALID_INPUT", message: "A message role must be user or assistant." } }, 400);
    }
    const textLength = (m: UIMessage) => m.parts.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0);
    const limitOf = (m: UIMessage) => (m.role === "user" ? MAX_USER_MESSAGE_CHARS : MAX_ASSISTANT_MESSAGE_CHARS);
    const tooLong = messages.find((m) => textLength(m) > limitOf(m));
    if (tooLong) {
      return json({ error: { code: "INVALID_INPUT", message: `A ${tooLong.role} message can be at most ${limitOf(tooLong)} characters.` } }, 400);
    }
    // A model that is not allowed is refused, never swapped for the default: the caller would otherwise credit the wrong model.
    if (body.model !== undefined && !allowedModelIds().includes(body.model)) {
      return json({ error: { code: "MODEL_NOT_ALLOWED", message: `Model ${String(body.model)} is not allowed on this server.` } }, 400);
    }
    // Per-user and global caps keep LLM spend bounded. They count only requests that passed validation.
    const { chatUser, chatGlobal } = getConfig().rateLimits;
    const limit = await hitRateLimit(`chat:${principal.userId}`, chatUser);
    if (!limit.allowed) return rateLimited("Too many messages. Try again in a few minutes.", limit.retryAfterSeconds);
    const global = await hitRateLimit("chat:global", chatGlobal);
    if (!global.allowed) return rateLimited("Genie is busy right now. Try again in a few minutes.", global.retryAfterSeconds);
    const modelId = body.model;
    const stream = await genieTurn({ userId: principal.userId, messages, modelId, abortSignal: request.signal, origin: originFromHeaders(request.headers, request.url) });
    return createUIMessageStreamResponse({ stream });
  } catch (error) {
    return errorResponse(error);
  }
}
