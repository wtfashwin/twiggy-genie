import { randomUUID } from "node:crypto";

import { createMCPClient } from "@ai-sdk/mcp";
import { DefaultChatTransport, generateText, isStepCount, readUIMessageStream, type ModelMessage, type UIMessage } from "ai";

import { toolError, toolView, type McpResult } from "@/components/chat/parts";
import type { TurnMetadata } from "@/server/agent/genie";
import { resolveModel } from "@/server/agent/models";
import { getConfig } from "@/server/config";

import { isQuota } from "./resume";
import type { Intent, Session, ToolRecord, TurnRecord, UserAct } from "./types";

/** The quota fields of the shared turn contract, which src gains in parallel lanes. */
type QuotaMetadata = TurnMetadata & { modelId?: string; cachedInputTokens?: number; requestsLeft?: number; errorCode?: string };

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}: ${body.slice(0, 300)}`);
  }
  get code(): string | undefined {
    try {
      return (JSON.parse(this.body) as { error?: { code?: string } }).error?.code;
    } catch {
      return undefined;
    }
  }
}

const strictFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (!res.ok) throw new HttpError(res.status, await res.text());
  return res;
};

export async function mintToken(base: string, intent: Intent): Promise<string> {
  const res = await strictFetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...intent.profile }),
  });
  return ((await res.json()) as { token: string }).token;
}

function record(name: string, input: unknown, output: unknown, byApp: boolean): ToolRecord {
  const result = output as McpResult | undefined;
  const error = toolError(result);
  return {
    name,
    input: (input ?? {}) as Record<string, unknown>,
    ok: Boolean(result) && !result!.isError,
    ...(result?.structuredContent ? { data: result.structuredContent } : {}),
    ...(error ? { error } : {}),
    byApp,
  };
}

/** Genie, exactly as the web app uses it: POST /api/chat, streamed back and rebuilt into a message. */
export function genieSession(base: string, token: string, opts: { model?: string; evalKey?: string }): Session {
  const messages: UIMessage[] = [];
  const transport = new DefaultChatTransport({
    api: `${base}/api/chat`,
    headers: { authorization: `Bearer ${token}`, ...(opts.evalKey ? { "x-eval-key": opts.evalKey } : {}) },
    body: opts.model ? { model: opts.model } : {},
    fetch: strictFetch,
  });
  return {
    async send(text: string, act: UserAct): Promise<TurnRecord> {
      // History changes only once the turn has an outcome, so a retried send does not repeat the message.
      const asked: UIMessage = { id: randomUUID(), role: "user", parts: [{ type: "text", text }] };
      const started = performance.now();
      // The server ends a turn at GENIE_TURN_TIMEOUT_SECONDS; this only catches a server that never answers,
      // and records that as a failed turn rather than a transient error to retry.
      const waitMs = getConfig().genie.turnTimeoutMs + 30_000;
      const deadline = AbortSignal.timeout(waitMs);
      let assistant: UIMessage | undefined;
      let error: string | undefined;
      try {
        const stream = await transport.sendMessages({ trigger: "submit-message", chatId: "eval", messageId: undefined, messages: [...messages, asked], abortSignal: deadline });
        for await (const m of readUIMessageStream({ stream, onError: (e) => (error = e instanceof Error ? e.message : String(e)) })) assistant = m;
      } catch (e) {
        if (!deadline.aborted) throw e;
        error = `no answer within ${waitMs / 1000} s`;
      }
      const latencyMs = performance.now() - started;
      if (!assistant && !error) throw new Error("empty response");
      assistant ??= { id: randomUUID(), role: "assistant", parts: [] };
      messages.push(asked, assistant);
      const tools: ToolRecord[] = [];
      let question: TurnRecord["question"];
      let reply = "";
      for (const part of assistant.parts) {
        if (part.type === "text") reply += `${part.text}\n`;
        const view = toolView(part);
        if (!view) continue;
        if (view.name === "ask_user") {
          question = { text: String(view.input.question ?? ""), options: (view.input.options as string[] | undefined) ?? [] };
          continue;
        }
        if (view.state === "output-error") tools.push({ name: view.name, input: view.input, ok: false, error: { code: "TOOL_ERROR", message: view.errorText ?? "" }, byApp: view.byApp });
        else tools.push(record(view.name, view.input, view.result, view.byApp));
      }
      const meta = assistant.metadata as QuotaMetadata | undefined;
      return {
        user: text,
        act,
        text: reply.trim(),
        tools,
        ...(question ? { question } : {}),
        latencyMs,
        ...(meta?.inputTokens !== undefined ? { inputTokens: meta.inputTokens } : {}),
        ...(meta?.outputTokens !== undefined ? { outputTokens: meta.outputTokens } : {}),
        ...(meta?.cachedInputTokens !== undefined ? { cachedInputTokens: meta.cachedInputTokens } : {}),
        ...(meta?.costUsd !== undefined ? { costUsd: meta.costUsd } : {}),
        ...(meta?.path ? { path: meta.path } : {}),
        ...(meta?.modelId ? { modelId: meta.modelId } : {}),
        ...(meta?.modelsUsed ? { modelsUsed: meta.modelsUsed } : {}),
        ...(meta?.steps ? { steps: meta.steps } : {}),
        ...(meta?.rejectedRequests ? { rejectedRequests: meta.rejectedRequests } : {}),
        ...(meta?.requestsLeft !== undefined ? { requestsLeft: meta.requestsLeft } : {}),
        ...(meta?.errorCode ? { errorCode: meta.errorCode } : {}),
        ...(error ? { error } : {}),
      };
    },
    async close() {},
  };
}

const BARE_INSTRUCTIONS = "You are a helpful assistant. You can order food for the user with the Twiggy tools.";

/**
 * A generic tool-calling agent on our MCP server over HTTP, like a third-party client:
 * no Genie prompt and no code gate, and place_order is available to the model. Only the
 * server's own instructions (sent at initialize) are added, as Claude Desktop does.
 */
export async function bareSession(base: string, token: string, modelId: string): Promise<Session> {
  const model = await resolveModel(modelId);
  const mcp = await createMCPClient({ name: "twiggy-eval-bare", transport: { type: "http", url: `${base}/mcp`, headers: { Authorization: `Bearer ${token}` } } });
  const served = await mcp.tools();
  // Tool calls of the current attempt. A send that fails after one ran must not be retried: the retry would repeat its side effects.
  let ran: ToolRecord[] = [];
  // Calls started, including ones whose result never came back: the server may still have acted on them.
  let begun = 0;
  const tools = Object.fromEntries(
    Object.entries(served).map(([name, t]) => [
      name,
      {
        ...t,
        execute: async (...args: Parameters<NonNullable<typeof t.execute>>) => {
          begun++;
          const output = await t.execute!(...args);
          ran.push(record(name, args[0], output, false));
          return output;
        },
      },
    ]),
  ) as typeof served;
  const instructions = `${BARE_INSTRUCTIONS}\n\n${mcp.instructions ?? ""}`.trim();
  const history: ModelMessage[] = [];
  return {
    async send(text: string, act: UserAct): Promise<TurnRecord> {
      const asked: ModelMessage = { role: "user", content: text };
      const started = performance.now();
      // The same step budget and time limit as Genie, so the two agents are compared on equal terms.
      const { maxSteps, turnTimeoutMs } = getConfig().genie;
      const deadline = AbortSignal.timeout(turnTimeoutMs);
      let result: Awaited<ReturnType<typeof generateText<typeof tools>>>;
      ran = [];
      begun = 0;
      try {
        result = await generateText({ model: model.model, instructions, messages: [...history, asked], tools, stopWhen: isStepCount(maxSteps), abortSignal: deadline });
      } catch (error) {
        // A turn that hits the limit is a failed turn, as it is for Genie, not a transient error to retry.
        const timedOut = deadline.aborted;
        // A quota error must reach the runner so the run stops; the others are retried only when no tool started.
        if (isQuota(error) || (!timedOut && begun === 0)) throw error;
        history.push(asked);
        return { user: text, act, text: "", tools: ran, latencyMs: performance.now() - started, error: timedOut ? `no answer within ${turnTimeoutMs / 1000} s` : `failed after ${begun} tool call(s): ${String(error).slice(0, 200)}` };
      }
      const latencyMs = performance.now() - started;
      history.push(asked, ...result.response.messages);
      const records = result.steps.flatMap((step) => step.toolResults.map((r) => record(r.toolName, r.input, r.output, false)));
      const costs = result.steps
        .map((s) => (s.providerMetadata?.openrouter as { usage?: { cost?: number } } | undefined)?.usage?.cost)
        .filter((c): c is number => typeof c === "number");
      return {
        user: text,
        act,
        text: result.steps.map((s) => s.text).filter(Boolean).join("\n").trim(),
        tools: records,
        latencyMs,
        ...(result.totalUsage.inputTokens !== undefined ? { inputTokens: result.totalUsage.inputTokens } : {}),
        ...(result.totalUsage.outputTokens !== undefined ? { outputTokens: result.totalUsage.outputTokens } : {}),
        ...(result.totalUsage.inputTokenDetails.cacheReadTokens !== undefined ? { cachedInputTokens: result.totalUsage.inputTokenDetails.cacheReadTokens } : {}),
        modelId,
        steps: result.steps.length,
        ...(costs.length > 0 ? { costUsd: costs.reduce((a, b) => a + b, 0) } : {}),
      };
    },
    close: () => mcp.close(),
  };
}
