import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import {
  convertToModelMessages,
  createUIMessageStream,
  hasToolCall,
  isStepCount,
  streamText,
  tool,
  toUIMessageStream,
  type LanguageModelUsage,
  type UIMessage,
  type UIMessageChunk,
  type UIMessageStreamWriter,
} from "ai";
import * as z from "zod";

import { getConfig } from "@/server/config";
import { serveMcp } from "@/server/mcp/handler";
import { viewCart } from "@/server/services/cart";
import { getProfileView } from "@/server/services/orders";

import { isAffirmation } from "./affirm";
import { resolveModel, type ResolvedModel } from "./models";
import { genieInstructions } from "./policy";
import { awaitsYesFor, clarificationsUsed, lastUserText, loadPendingPreview, type PendingPreview } from "./state";


export interface TurnStats {
  modelId: string;
  /** "gate" when code handled the turn (placing a confirmed order) without calling the model. */
  path: "gate" | "model";
  steps: number;
  usage?: LanguageModelUsage;
  /** Exact cost reported by OpenRouter, when the provider reports one. */
  costUsd?: number;
}

/** What the client (and the eval runner) learns about a turn: which path ran, tokens and cost. */
export interface TurnMetadata {
  modelId: string;
  path: TurnStats["path"];
  steps: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

function metadataOf(stats: TurnStats): TurnMetadata {
  return {
    modelId: stats.modelId,
    path: stats.path,
    steps: stats.steps,
    ...(stats.usage?.inputTokens !== undefined ? { inputTokens: stats.usage.inputTokens } : {}),
    ...(stats.usage?.outputTokens !== undefined ? { outputTokens: stats.usage.outputTokens } : {}),
    ...(stats.costUsd !== undefined ? { costUsd: stats.costUsd } : {}),
  };
}

export interface GenieTurnOptions {
  userId: string;
  messages: UIMessage[];
  modelId?: string;
  /** Injected model (tests); otherwise resolved from modelId or the environment. */
  model?: ResolvedModel;
  abortSignal?: AbortSignal;
  /** Overrides GENIE_TURN_TIMEOUT_SECONDS; tests use it. */
  turnTimeoutMs?: number;
  onStats?: (stats: TurnStats) => void;
}

const askUser = tool({
  description:
    "Ask the user ONE short clarifying question, only when the answer changes the outcome and the profile cannot answer it. Offer 2 to 4 short options. Put the question here, not in your text. This ends your turn.",
  inputSchema: z.object({
    question: z.string().max(200),
    options: z.array(z.string().max(60)).max(4).optional(),
  }),
  execute: async () => ({ asked: true }),
});

/** Genie talks to Twiggy through the same MCP tools as any client, served in-process for the session user. */
async function connectMcp(userId: string): Promise<MCPClient> {
  return createMCPClient({
    name: "twiggy-genie",
    transport: {
      type: "http",
      url: "http://genie.internal/mcp",
      fetch: async (input, init) => serveMcp(new Request(input, init), { userId, client: "genie" }),
    },
  });
}

function writeText(writer: UIMessageStreamWriter, text: string): void {
  const id = `text-${Math.random().toString(36).slice(2, 10)}`;
  writer.write({ type: "text-start", id });
  writer.write({ type: "text-delta", id, delta: text });
  writer.write({ type: "text-end", id });
}

interface CallResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
}

interface ToolError {
  code?: string;
  message?: string;
  total_inr?: number;
  budget_inr?: number;
  high_value_threshold_inr?: number;
  reasons?: string[];
}

function errorOf(result: CallResult): ToolError {
  try {
    return (JSON.parse(result.content?.[0]?.text ?? "{}") as { error?: ToolError }).error ?? {};
  } catch {
    return {};
  }
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

function reconfirmQuestion(error: ToolError, fallbackTotal: number): string {
  const total = inr(error.total_inr ?? fallbackTotal);
  const why: string[] = [];
  if (error.reasons?.includes("high_value") && error.high_value_threshold_inr != null) why.push(`${total} is above ${inr(error.high_value_threshold_inr)}`);
  if (error.reasons?.includes("over_budget") && error.budget_inr != null) why.push(`${total} is over your ${inr(error.budget_inr)} budget`);
  return `One more check before I place it: ${why.join(" and ") || `the total is ${total}`}. Do you still want to place this order? Reply yes to confirm.`;
}

/**
 * The model's view of the chat. place_order steps were taken by code, not the model, and the
 * model has no place_order tool, so those parts are dropped; the text written next to them
 * already tells the model what happened.
 */
function historyForModel(messages: UIMessage[]): UIMessage[] {
  return messages.map((m) =>
    m.role !== "assistant"
      ? m
      : {
          ...m,
          parts: m.parts.filter((p) => {
            const part = p as { type: string; toolName?: string };
            return part.type !== "tool-place_order" && !(part.type === "dynamic-tool" && part.toolName === "place_order");
          }),
        },
  );
}

/** Runs one MCP tool in code and shows it in the trace exactly like a model-initiated call. */
async function codeToolCall(
  writer: UIMessageStreamWriter,
  mcp: MCPClient,
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
): Promise<CallResult> {
  const toolCallId = `code-${toolName}-${Date.now().toString(36)}`;
  writer.write({ type: "tool-input-available", toolCallId, toolName, input, dynamic: true });
  const result = (await mcp.callTool({ name: toolName, arguments: input, options: { signal } })) as CallResult;
  writer.write({ type: "tool-output-available", toolCallId, output: result, dynamic: true });
  return result;
}

/**
 * The code gate. The model never sees place_order: when the user plainly says yes to the
 * preview on screen, code places it. If the server asks for a second confirmation, code asks
 * the user, and only the next plain yes sends reconfirmed=true.
 */
async function placeConfirmedOrder(writer: UIMessageStreamWriter, mcp: MCPClient, pending: PendingPreview, signal: AbortSignal): Promise<void> {
  writer.write({ type: "start-step" });
  const input = { confirmation_id: pending.confirmationId, ...(pending.armed ? { reconfirmed: true } : {}) };
  const result = await codeToolCall(writer, mcp, "place_order", input, signal);
  if (!result.isError) {
    writer.write({ type: "finish-step" });
    writeText(writer, `${String(result.structuredContent?.message_for_user ?? "Order placed.")} I'll keep you posted on its status.`);
    return;
  }
  const error = errorOf(result);
  if (error.code === "RECONFIRMATION_REQUIRED") {
    writer.write({ type: "finish-step" });
    writeText(writer, reconfirmQuestion(error, pending.totalInr));
    return;
  }
  if (error.code === "CART_CHANGED" || error.code === "CONFIRMATION_EXPIRED") {
    const preview = await codeToolCall(writer, mcp, "preview_order", {}, signal);
    writer.write({ type: "finish-step" });
    writeText(
      writer,
      preview.isError
        ? `That summary is out of date and I couldn't make a new one: ${errorOf(preview).message ?? "unknown error"}`
        : `That summary was out of date, so here is the current one. ${String(preview.structuredContent?.message_for_user ?? "")}`,
    );
    return;
  }
  writer.write({ type: "finish-step" });
  writeText(writer, `I couldn't place the order: ${error.message ?? "unknown error"}`);
}

export async function genieTurn(opts: GenieTurnOptions): Promise<ReadableStream<UIMessageChunk>> {
  const { genie, rules } = getConfig();
  // One deadline for the whole turn, set before any work: the code gate and the model loop both stop at it.
  const deadline = AbortSignal.timeout(opts.turnTimeoutMs ?? genie.turnTimeoutMs);
  const signal = opts.abortSignal ? AbortSignal.any([opts.abortSignal, deadline]) : deadline;
  const messages = opts.messages.slice(-genie.maxHistoryMessages);
  const model = opts.model ?? (await resolveModel(opts.modelId));
  const pending = await loadPendingPreview(opts.userId);
  const gated = Boolean(pending && isAffirmation(lastUserText(messages)) && awaitsYesFor(messages, pending.confirmationId));
  const mcp = await connectMcp(opts.userId);

  return createUIMessageStream({
    originalMessages: messages,
    execute: async ({ writer }) => {
      writer.write({ type: "start" });
      if (gated) {
        await placeConfirmedOrder(writer, mcp, pending!, signal);
        const stats: TurnStats = { modelId: model.id, path: "gate", steps: 0 };
        opts.onStats?.(stats);
        writer.write({ type: "message-metadata", messageMetadata: metadataOf(stats) });
        writer.write({ type: "finish", finishReason: "stop" });
        return;
      }

      const [mcpTools, profile, cart] = await Promise.all([mcp.tools(), getProfileView(opts.userId), viewCart(opts.userId)]);
      const { place_order: _placeOrder, ...modelTools } = mcpTools;
      void _placeOrder;
      const asked = clarificationsUsed(messages);
      const tools = { ...modelTools, ask_user: askUser };
      const result = streamText({
        model: model.model,
        instructions: genieInstructions({ profile, cart, pending, clarificationsUsed: asked, now: new Date(), highValueThresholdInr: rules.highValueThresholdInr }),
        messages: await convertToModelMessages(historyForModel(messages), { tools, ignoreIncompleteToolCalls: true }),
        tools,
        activeTools: asked >= 1 ? (Object.keys(modelTools) as Array<keyof typeof tools>) : undefined,
        stopWhen: [isStepCount(genie.maxSteps), hasToolCall("ask_user")],
        // On abort the SDK rejects the result promises with the signal's reason, so the turn ends in onError.
        abortSignal: signal,
      });
      // The outer stream owns start/finish, so per-turn stats can ride along as message metadata.
      writer.merge(toUIMessageStream({ stream: result.stream, sendStart: false, sendFinish: false, sendReasoning: false }));
      const [steps, usage, finishReason] = await Promise.all([result.steps, result.totalUsage, result.finishReason]);
      const costs = steps.map((s) => (s.providerMetadata?.openrouter as { usage?: { cost?: number } } | undefined)?.usage?.cost);
      const known = costs.filter((c): c is number => typeof c === "number");
      const stats: TurnStats = {
        modelId: model.id,
        path: "model",
        steps: steps.length,
        usage,
        ...(known.length > 0 ? { costUsd: known.reduce((a, b) => a + b, 0) } : {}),
      };
      opts.onStats?.(stats);
      writer.write({ type: "message-metadata", messageMetadata: metadataOf(stats) });
      writer.write({ type: "finish", finishReason });
    },
    onError: (error) => {
      console.error("genie turn failed", error);
      return deadline.aborted ? "Genie took too long to answer. Check your cart and orders before trying again." : "Genie hit a problem. Please try again.";
    },
    onEnd: async () => {
      await mcp.close();
    },
  });
}
