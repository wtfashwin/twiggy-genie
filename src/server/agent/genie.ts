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

import { byRatingThenPrice, runnerUps, type Alternatives, type Choice } from "@/core/alternatives";
import type { CartLine, OrderView, Preview, SearchHit } from "@/core/schemas";
import type { SuggestedDish } from "@/core/suggest";
import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";
import { serveMcp } from "@/server/mcp/handler";
import { swapCartDish, viewCart } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import { getProfileView, listOrders } from "@/server/services/orders";

import { isAffirmation } from "./affirm";
import { DAILY_LIMIT_FALLBACK_SECONDS, requestsLeft, resolveChain, type ResolvedModel } from "./models";
import { CONTEXT_TAG, defuseContextTag, genieInstructions, MAX_CHAT_MESSAGES, turnContext } from "./policy";
import { compactTools, conversationText, selectModelTools } from "./diet";
import { asksConfirmInText, awaitsYesFor, reconfirmAsked, CANCEL_PENDING, clarificationsUsed, lastUserText, loadPendingPreview, offeredChoices, pendingCancelFor, showsPlacedOrder, showsPreview, swapRequest, type PendingPreview } from "./state";


export interface TurnStats {
  /** Absent on a gate turn that ran with no model configured. */
  modelId?: string;
  /** "gate" when code handled the turn (placing or cancelling a confirmed order, or swapping the previewed dish) without calling the model. */
  path: "gate" | "model";
  steps: number;
  usage?: LanguageModelUsage;
  /** Input tokens read from the provider's prompt cache, summed over the turn. */
  cachedInputTokens?: number;
  /** Exact cost reported by OpenRouter, when the provider reports one. */
  costUsd?: number;
  /** Requests the provider says are left today for modelId. */
  requestsLeft?: number;
  /** Every model that served a request this turn, in order: a rate-limited model hands the next request to the next one. */
  modelsUsed?: string[];
  /** Requests the provider rejected for a malformed tool call and Genie sent again. They count against the quota, but their tokens are not in the usage. */
  rejectedRequests?: number;
  /** Set when the turn ended because every allowed model is out of quota. */
  errorCode?: "LLM_QUOTA_EXHAUSTED";
  retryAfterSeconds?: number;
}

/** What the client (and the eval runner) learns about a turn: which path ran, tokens and cost. */
export interface TurnMetadata {
  modelId?: string;
  path: TurnStats["path"];
  steps: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  costUsd?: number;
  requestsLeft?: number;
  modelsUsed?: string[];
  rejectedRequests?: number;
  errorCode?: "LLM_QUOTA_EXHAUSTED";
  retryAfterSeconds?: number;
}

function metadataOf(stats: TurnStats): TurnMetadata {
  return {
    ...(stats.modelId !== undefined ? { modelId: stats.modelId } : {}),
    path: stats.path,
    steps: stats.steps,
    ...(stats.usage?.inputTokens !== undefined ? { inputTokens: stats.usage.inputTokens } : {}),
    ...(stats.usage?.outputTokens !== undefined ? { outputTokens: stats.usage.outputTokens } : {}),
    ...(stats.cachedInputTokens !== undefined ? { cachedInputTokens: stats.cachedInputTokens } : {}),
    ...(stats.costUsd !== undefined ? { costUsd: stats.costUsd } : {}),
    ...(stats.requestsLeft !== undefined ? { requestsLeft: stats.requestsLeft } : {}),
    ...(stats.modelsUsed ? { modelsUsed: stats.modelsUsed } : {}),
    ...(stats.rejectedRequests ? { rejectedRequests: stats.rejectedRequests } : {}),
    ...(stats.errorCode ? { errorCode: stats.errorCode, retryAfterSeconds: stats.retryAfterSeconds } : {}),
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
  /** The site's address, for the join link start_group_order hands out. */
  origin?: string;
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

/**
 * The model's cancel_order never cancels. It looks the order up (read-only) and returns the question
 * for the user; code cancels only on the user's next plain yes. The facts come from the order, not the model.
 */
function cancelRequest(mcp: MCPClient, signal: AbortSignal) {
  // One question per turn, so the order the user is asked about is the only one a yes can cancel.
  let asked = false;
  return tool({
    description: "Ask to cancel an order. This never cancels: the app asks the user to confirm and cancels only after their yes. This ends your turn.",
    inputSchema: z.object({ order_id: z.string().min(1).max(40) }),
    execute: async ({ order_id }): Promise<CallResult> => {
      if (asked) return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: { message: "Only one order can be asked about at a time." } }) }] };
      asked = true;
      const tracked = (await mcp.callTool({ name: "track_order", arguments: { order_id }, options: { signal } })) as CallResult;
      if (tracked.isError) return tracked;
      const order = tracked.structuredContent as unknown as OrderView;
      const message_for_user = order.can_cancel
        ? `Cancel order ${order.order_id} from ${order.restaurant.name} (${inr(order.total_inr)})? Reply yes to cancel.`
        : `Order ${order.order_id} is ${order.status.toLowerCase().replaceAll("_", " ")}, so it can't be cancelled.`;
      return { structuredContent: { status: order.can_cancel ? CANCEL_PENDING : "NOT_CANCELLABLE", order_id: order.order_id, message_for_user } };
    },
  });
}

/** Genie talks to Twiggy through the same MCP tools as any client, served in-process for the session user. */
async function connectMcp(userId: string, origin?: string): Promise<MCPClient> {
  return createMCPClient({
    name: "twiggy-genie",
    transport: {
      type: "http",
      url: "http://genie.internal/mcp",
      fetch: async (input, init) => serveMcp(new Request(input, init), { userId, client: "genie", origin }),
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

/** "try again after 14:05 IST" for a wait of `seconds` from now. */
const quotaReply = (seconds: number) =>
  `Genie's free model quota is used up for now. Your cart is saved; try again after ${new Date(Date.now() + seconds * 1000).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} IST.`;

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

function reconfirmQuestion(error: ToolError, fallbackTotal: number): string {
  const total = inr(error.total_inr ?? fallbackTotal);
  const why: string[] = [];
  if (error.reasons?.includes("high_value") && error.high_value_threshold_inr != null) why.push(`${total} is above ${inr(error.high_value_threshold_inr)}`);
  if (error.reasons?.includes("over_budget") && error.budget_inr != null) why.push(`${total} is over your ${inr(error.budget_inr)} budget`);
  return `One more check before I place it: ${why.join(" and ") || `the total is ${total}`}. Do you still want to place this order? Reply yes to confirm.`;
}

/** The preview_order result of a step, when that call succeeded. */
function previewOf(step: { toolResults: ReadonlyArray<{ toolName: string; output: unknown }> }): CallResult | undefined {
  const hit = step.toolResults.find((r) => r.toolName === "preview_order" && !(r.output as CallResult).isError);
  return hit && (hit.output as CallResult);
}

/** Starting, joining or leaving a group changes who the cart belongs to, which voids a confirmation as an edit does. */
const CART_CHANGING_TOOLS = new Set(["add_to_cart", "update_cart_item", "set_cart_constraints", "start_group_order", "join_group_order", "leave_group_order"]);

/** True when the turn changed the cart's items or limits and no successful preview_order came after, so no preview on screen shows the cart as it now is. Changed limits void a confirmation too. */
function cartChangedAfterPreview(steps: ReadonlyArray<{ toolResults: ReadonlyArray<{ toolName: string; output: unknown }> }>): boolean {
  const ok = steps.flatMap((s) => s.toolResults).filter((r) => !(r.output as CallResult).isError);
  const lastPreview = ok.findLastIndex((r) => r.toolName === "preview_order");
  return ok.slice(lastPreview + 1).some((r) => CART_CHANGING_TOOLS.has(r.toolName));
}

/** The cancel_order result of a step: the question for the user, or why there is none. */
function cancelOf(step: { toolResults: ReadonlyArray<{ toolName: string; output: unknown }> }): CallResult | undefined {
  const results = step.toolResults.filter((r) => r.toolName === "cancel_order").map((r) => r.output as CallResult);
  // A rejected second request can finish first; the question comes from the request that was accepted.
  return results.find((r) => !r.isError) ?? results[0];
}

/** Letters outside Latin script: the reply must then be in the user's language, so the model writes it. */
const NON_LATIN_LETTER = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;

/**
 * The model's view of the chat. place_order steps were taken by code, not the model, and the
 * model has no place_order tool, so those parts are dropped; the text written next to them
 * already tells the model what happened.
 */
function historyForModel(messages: UIMessage[]): UIMessage[] {
  return messages.map((m) =>
    m.role === "user"
      ? { ...m, parts: m.parts.map((p) => (p.type === "text" ? { ...p, text: defuseContextTag(p.text) } : p)) }
      : m.role !== "assistant"
      ? m
      : {
          ...m,
          parts: m.parts
            .filter((p) => {
              const part = p as { type: string; toolName?: string };
              return part.type !== "tool-place_order" && !(part.type === "dynamic-tool" && part.toolName === "place_order");
            })
            .map((p) => (p.type === "text" ? { ...p, text: defuseContextTag(p.text) } : p)),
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
async function placeConfirmedOrder(writer: UIMessageStreamWriter, mcp: MCPClient, pending: PendingPreview, reconfirmedByUser: boolean, signal: AbortSignal): Promise<void> {
  writer.write({ type: "start-step" });
  // Armed is stored in the database; only a yes to the re-confirm question on screen may send reconfirmed. Any other yes gets the question again.
  const input = { confirmation_id: pending.confirmationId, ...(pending.armed && reconfirmedByUser ? { reconfirmed: true } : {}) };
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
  if (error.code === "OUT_OF_STOCK") {
    writeText(writer, `${error.message ?? "A dish in your cart is sold out."} Nothing was ordered. Tell me what you'd like instead and I'll find another dish.`);
    return;
  }
  writeText(writer, `I couldn't place the order: ${error.message ?? "unknown error"}`);
}

/** The cancel gate: the user said yes to the question code wrote, so code cancels that order. */
async function cancelConfirmedOrder(writer: UIMessageStreamWriter, mcp: MCPClient, orderId: string, signal: AbortSignal): Promise<void> {
  writer.write({ type: "start-step" });
  const result = await codeToolCall(writer, mcp, "cancel_order", { order_id: orderId }, signal);
  writer.write({ type: "finish-step" });
  writeText(writer, result.isError ? `I couldn't cancel the order: ${errorOf(result).message ?? "unknown error"}` : String(result.structuredContent?.message_for_user ?? "Order cancelled."));
}

const choiceOf = (d: SearchHit["matching_dishes"][number], restaurant: { id: string; name: string }): Choice => ({
  dish_id: d.dish_id,
  name: d.name,
  restaurant_id: restaurant.id,
  restaurant_name: restaurant.name,
  price_inr: d.price_inr,
  rating: d.rating,
  eta_minutes: d.eta_minutes,
  spice_level: d.spice_level,
});

/** Dishes this turn's successful searches and suggestions returned, from restaurants that can take an order now. */
function candidatesFrom(results: ReadonlyArray<{ toolName: string; output: unknown }>): Choice[] {
  const out: Choice[] = [];
  for (const { toolName, output } of results) {
    const { isError, structuredContent: data } = output as CallResult;
    if (isError) continue;
    if (toolName === "search_restaurants") {
      for (const hit of (data?.results ?? []) as SearchHit[]) {
        if (hit.can_order) out.push(...hit.matching_dishes.map((d) => choiceOf(d, { id: hit.restaurant_id, name: hit.name })));
      }
    } else if (toolName === "suggest_dishes") {
      // Suggestions are orderable already; they name their restaurant on each dish.
      out.push(...((data?.dishes ?? []) as SuggestedDish[]).map((d) => choiceOf(d, { id: d.restaurant_id, name: d.restaurant_name })));
    }
  }
  return out;
}

/** The runner-ups to show under a preview of one dish. Several dishes in the cart leave nothing to swap, so none. */
async function choicesFor(userId: string, preview: Preview, results: ReadonlyArray<{ toolName: string; output: unknown }>): Promise<Alternatives | undefined> {
  const [line, ...others] = preview.items;
  if (!line || others.length > 0) return undefined;
  const options = runnerUps(candidatesFrom(results), line.dish_id, line.qty, (await viewCart(userId)).constraints);
  return options.length > 0 ? { replaces: { dish_id: line.dish_id, name: line.name }, quantity: line.qty, options } : undefined;
}

/** The dish of a one-dish cart as a choice, so a swap can offer it again. The cart's ETA is that dish's ETA. */
async function cartChoice(cart: { restaurant?: { restaurant_id: string; name: string }; eta?: { total_minutes: number } }, line: CartLine): Promise<Choice> {
  const rating = (await getCatalogue()).dishes.get(line.dish_id)!.rating;
  return { dish_id: line.dish_id, name: line.name, restaurant_id: cart.restaurant!.restaurant_id, restaurant_name: cart.restaurant!.name, price_inr: line.price_inr, rating, eta_minutes: cart.eta!.total_minutes, spice_level: line.spice_level };
}

/**
 * The swap gate: the user tapped "Pick this instead" under the preview on screen. One swapCartDish call does it in one
 * transaction: a refusal (unsafe, closed, over a limit) rolls back, so the cart, its limits and the open confirmation stay as they were.
 * Only a successful swap changes the cart, and then code previews it, so the yes gate has a new confirmation to answer.
 */
async function swapPreviewedDish(writer: UIMessageStreamWriter, mcp: MCPClient, userId: string, messages: UIMessage[], dishId: string, signal: AbortSignal): Promise<void> {
  const before = await viewCart(userId);
  const [line, ...others] = before.items;
  writer.write({ type: "start-step" });
  if (!line || others.length > 0) {
    writer.write({ type: "finish-step" });
    writeText(writer, "I can swap a dish only when the order has just one. Tell me what to change.");
    return;
  }
  const offered = offeredChoices(messages);
  const shown = offered?.replaces.dish_id === line.dish_id ? offered : undefined;
  const swapped = await codeSwap(writer, userId, dishId);
  if (swapped.isError) {
    writer.write({ type: "finish-step" });
    writeText(writer, `I couldn't swap to that dish: ${errorOf(swapped).message ?? "unknown error"} Your order is unchanged.`);
    // The tapped row stays out; the others are still good, and this message is now the newest one.
    if (shown) writer.write({ type: "data-alternatives", data: { ...shown, options: shown.options.filter((o) => o.dish_id !== dishId) } });
    return;
  }
  const preview = await codeToolCall(writer, mcp, "preview_order", {}, signal);
  writer.write({ type: "finish-step" });
  if (preview.isError) {
    writeText(writer, `I swapped the dish, but couldn't prepare the new order summary: ${errorOf(preview).message ?? "unknown error"} Ask me to show the order again to confirm it.`);
    return;
  }
  writeText(writer, String(preview.structuredContent?.message_for_user ?? ""));
  const chosen = shown?.options.find((o) => o.dish_id === dishId);
  if (shown && chosen) {
    const options = [...shown.options.filter((o) => o !== chosen), await cartChoice(before, line)].sort(byRatingThenPrice);
    writer.write({ type: "data-alternatives", data: { replaces: { dish_id: chosen.dish_id, name: chosen.name }, quantity: line.qty, options } satisfies Alternatives });
  }
}

/** The preview again, written by code, for a yes that answered a plain-text summary. Nothing is placed. */
async function restatePreview(writer: UIMessageStreamWriter, mcp: MCPClient, userId: string, signal: AbortSignal): Promise<void> {
  writer.write({ type: "start-step" });
  const preview = await codeToolCall(writer, mcp, "preview_order", {}, signal);
  writer.write({ type: "finish-step" });
  if (preview.isError) {
    writeText(writer, `I couldn't prepare the order summary: ${errorOf(preview).message ?? "unknown error"}`);
    return;
  }
  writeText(writer, `Nothing is placed yet. ${String(preview.structuredContent?.message_for_user ?? "")}`);
  const { untracked_allergens: untracked } = await getProfileView(userId);
  if (untracked.length > 0) writeText(writer, untrackedCaution(untracked));
}

/** The swap as a trace entry by the app. It calls the cart service, not MCP: the swap is Genie's own, so it is not a tool any client sees. */
async function codeSwap(writer: UIMessageStreamWriter, userId: string, dishId: string): Promise<CallResult> {
  const toolCallId = `code-swap_cart_dish-${Date.now().toString(36)}`;
  writer.write({ type: "tool-input-available", toolCallId, toolName: "swap_cart_dish", input: { dish_id: dishId }, dynamic: true });
  let result: CallResult;
  try {
    result = { structuredContent: (await swapCartDish(userId, dishId)) as unknown as Record<string, unknown> };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    result = { isError: true, content: [{ type: "text", text: JSON.stringify({ error: error.toJSON() }) }] };
  }
  writer.write({ type: "tool-output-available", toolCallId, output: result, dynamic: true });
  return result;
}

/** The model-path stats every turn has: which models served it, the last one, and what that one has left today. */
function turnStats(model: ResolvedModel, steps: number): TurnStats {
  const modelId = model.chain?.served() ?? model.id;
  const left = requestsLeft(modelId);
  const rejected = model.chain?.rejectedRequests() ?? 0;
  return { modelId, path: "model", steps, modelsUsed: model.chain?.servedModels() ?? [model.id], ...(rejected ? { rejectedRequests: rejected } : {}), ...(left !== undefined ? { requestsLeft: left } : {}) };
}

const ALREADY_PLACED = "That order is already placed. Ask me for its status, or tell me what you'd like next.";
const STALE_YES = "Nothing is waiting to be placed. Your cart changed or the summary ran out, so ask Genie for a new summary.";
const CUT_SHORT = "I stopped before finishing: this request took more steps than I can take in one turn. Tell me what you'd like to change, or ask again with a smaller request.";
const CUT_SHORT_WITH_SUMMARY = "I stopped before finishing: this request took more steps than I can take in one turn. Check the summary above, then reply yes to place it, or tell me what to change.";
const NO_REPLY = "I didn't manage to write a reply to that. Try again, or say it another way.";
const TOO_SLOW = "Genie took too long to answer. Check your cart and orders before trying again.";
const untrackedCaution = (names: readonly string[]) =>
  `Twiggy's data does not track ${names.join(", ")}: check each dish for ${names.length > 1 ? "them" : "it"} before you reply yes.`;

export async function genieTurn(opts: GenieTurnOptions): Promise<ReadableStream<UIMessageChunk>> {
  const { genie, rules } = getConfig();
  // One deadline for the whole turn, set before any work: the code gate and the model loop both stop at it.
  const deadline = AbortSignal.timeout(opts.turnTimeoutMs ?? genie.turnTimeoutMs);
  const signal = opts.abortSignal ? AbortSignal.any([opts.abortSignal, deadline]) : deadline;
  const history = opts.messages.slice(-MAX_CHAT_MESSAGES);
  const cut = history.slice(-genie.maxHistoryMessages);
  // Some providers refuse a history that opens on a reply, and the cut can land on one.
  const messages = cut.slice(Math.max(0, cut.findIndex((m) => m.role === "user")));
  const pending = await loadPendingPreview(opts.userId);
  const yes = isAffirmation(lastUserText(messages), pending?.totalInr);
  // A tap on "Pick this instead" is not a yes; with no preview on screen it goes to the model like any message.
  const swapId = swapRequest(messages);
  const swapping = Boolean(swapId && pending && awaitsYesFor(messages, pending.confirmationId));
  const gated = !swapping && Boolean(pending && yes && awaitsYesFor(messages, pending.confirmationId));
  // "cancel" blocks a plain yes, but is natural when answering "Cancel order X?" ("yes, cancel it").
  const cancelId = !swapping && !gated && isAffirmation(lastUserText(messages).replace(/\bcancel\b/gi, "")) ? pendingCancelFor(messages) : undefined;
  // A yes to a summary that no longer matches the cart must not reach the model: it has no place_order tool and would only claim to have placed the order.
  const placedYes = !swapping && !gated && !cancelId && !pending && yes && showsPlacedOrder(messages);
  const staleYes = !swapping && !gated && !cancelId && !pending && yes && showsPreview(messages);
  // A yes to a summary the model wrote as plain text has no confirmation behind it: code shows the real preview, so the model cannot claim an order.
  const restating = !swapping && !gated && !cancelId && Boolean(pending) && yes && asksConfirmInText(messages);
  const codeTurn = swapping || gated || Boolean(cancelId) || staleYes || placedYes || restating;
  // The code gates need no model, so a missing key or an empty quota must not block them.
  const chosen = opts.model ?? (codeTurn ? undefined : await resolveChain(opts.modelId));
  const quotaWait = codeTurn ? undefined : chosen?.chain?.exhaustedFor();
  if (quotaWait !== undefined) {
    throw new DomainError("LLM_QUOTA_EXHAUSTED", "Genie's free model quota is used up for now.", { details: { retry_after_seconds: quotaWait } });
  }
  const mcp = await connectMcp(opts.userId, opts.origin);

  return createUIMessageStream({
    originalMessages: messages,
    execute: async ({ writer }) => {
      // Closed here, not only in onEnd: onEnd runs once a reader pulls the stream, so a consumer that never reads would leak the client.
      // A transient part reaches the client's onData only, never the message history; it tells the user why nothing is moving.
      const stopWaitStatus = chosen?.chain?.onWait((seconds) => writer.write({ type: "data-wait", data: { seconds }, transient: true }));
      try {
        writer.write({ type: "start" });
        if (codeTurn) {
          if (swapping) await swapPreviewedDish(writer, mcp, opts.userId, messages, swapId!, signal);
          else if (placedYes) writeText(writer, ALREADY_PLACED);
          else if (staleYes) writeText(writer, STALE_YES);
          else if (restating) await restatePreview(writer, mcp, opts.userId, signal);
          else if (cancelId) await cancelConfirmedOrder(writer, mcp, cancelId, signal);
          else await placeConfirmedOrder(writer, mcp, pending!, reconfirmAsked(messages, pending!.confirmationId), signal);
          const stats: TurnStats = { modelId: chosen?.id ?? opts.modelId, path: "gate", steps: 0 };
          opts.onStats?.(stats);
          writer.write({ type: "message-metadata", messageMetadata: metadataOf(stats) });
          writer.write({ type: "finish", finishReason: "stop" });
          return;
        }

        // Only a turn with no code gate gets here, and only such a turn resolved a model.
        const model = chosen!;
        const [mcpTools, profile, cart, [latest]] = await Promise.all([mcp.tools(), getProfileView(opts.userId), viewCart(opts.userId), listOrders(opts.userId, 1)]);
        const { place_order: _placeOrder, ...modelTools } = mcpTools;
        void _placeOrder;
        const asked = clarificationsUsed(history);
        // Every tool is compacted, so old tool results in the history shrink too; the model is offered only this turn's subset.
        const tools = { ...compactTools(modelTools), cancel_order: cancelRequest(mcp, signal), ask_user: askUser };
        const hasActiveOrder = latest !== undefined && latest.status !== "DELIVERED" && latest.status !== "CANCELLED";
        const offered = selectModelTools(Object.keys(tools), { hasActiveOrder, hasGroup: cart.group !== undefined, text: conversationText(messages) });
        const context = turnContext({ profile, cart, pending, clarificationsUsed: asked, now: new Date(), highValueThresholdInr: rules.highValueThresholdInr });
        const modelMessages = await convertToModelMessages(historyForModel(messages), { tools, ignoreIncompleteToolCalls: true });
        // Only the newest user message carries the context; older turns stay byte-identical so the provider can cache them.
        const newest = modelMessages.findLastIndex((m) => m.role === "user");
        const newestMessage = modelMessages[newest];
        if (newestMessage?.role === "user") {
          const content = typeof newestMessage.content === "string" ? [{ type: "text" as const, text: newestMessage.content }] : newestMessage.content;
          modelMessages[newest] = { ...newestMessage, content: [{ type: "text", text: `<${CONTEXT_TAG}>\n${context}\n</${CONTEXT_TAG}>` }, ...content] };
        }
        // A successful preview ends the loop: code writes the reply, unless the user's language needs the model.
        // Untracked allergens need the model's warning, which the app-written summary lacks.
        const appWritesReply = !NON_LATIN_LETTER.test(lastUserText(messages)) && profile.untracked_allergens.length === 0;
        const result = streamText({
          model: model.model,
          instructions: genieInstructions(rules.highValueThresholdInr),
          messages: modelMessages,
          tools,
          activeTools: (asked >= 1 ? offered.filter((name) => name !== "ask_user") : offered) as Array<keyof typeof tools>,
          stopWhen: [isStepCount(genie.maxSteps), hasToolCall("ask_user"), hasToolCall("cancel_order"), ({ steps }) => appWritesReply && previewOf(steps.at(-1)!) !== undefined],
          // On abort the SDK rejects the result promises with the signal's reason, so the turn ends in onError.
          abortSignal: signal,
        });
        // The outer stream owns start/finish, so per-turn stats can ride along as message metadata.
        // Written chunk by chunk, not merged, so code's reply is guaranteed to follow the last tool output.
        let quotaError = false;
        const reader = toUIMessageStream({
          stream: result.stream,
          sendStart: false,
          sendFinish: false,
          sendReasoning: false,
          // Only the chain's own quota error gets the quota reply; any other error stays an error part.
          onError: (error) => {
            quotaError = error instanceof DomainError && error.code === "LLM_QUOTA_EXHAUSTED";
            // The user and the eval get a plain text, not the provider's raw message; the log keeps the
            // message and status but not the rest of an APICallError, whose requestBodyValues hold the user's prompt.
            const { name, message, statusCode } = (error ?? {}) as { name?: string; message?: string; statusCode?: number };
            console.error("genie model error", { name, message, statusCode });
            // The SDK reports a deadline abort as an abort, not an error; this keeps the reply right if that changes.
            /* v8 ignore next -- safety net: depends on how the AI SDK reports an aborted stream */
            return deadline.aborted ? TOO_SLOW : "Genie hit a model error. Please try again.";
          },
        }).getReader();
        let exhaustedFor: number | undefined;
        let errorShown = false;
        for (let r = await reader.read(); !r.done; r = await reader.read()) {
          // A quota error becomes one clear reply below, not an error part.
          if (r.value.type === "error" && quotaError) {
            exhaustedFor = model.chain?.exhaustedFor() ?? DAILY_LIMIT_FALLBACK_SECONDS;
            continue;
          }
          if (r.value.type === "error") errorShown = true;
          writer.write(r.value);
        }
        if (exhaustedFor !== undefined) {
          writeText(writer, quotaReply(exhaustedFor));
          const stats: TurnStats = { ...turnStats(model, (await Promise.resolve(result.steps).catch(() => [])).length), errorCode: "LLM_QUOTA_EXHAUSTED", retryAfterSeconds: exhaustedFor };
          opts.onStats?.(stats);
          writer.write({ type: "message-metadata", messageMetadata: metadataOf(stats) });
          writer.write({ type: "finish", finishReason: "stop" });
          return;
        }
        const [steps, usage, finishReason] = await Promise.all([result.steps, result.totalUsage, result.finishReason]);
        let preview = appWritesReply ? previewOf(steps.at(-1)!) : undefined;
        let previewFailed = false;
        // The model may end a turn that changed the cart with its own summary and no preview_order, so no confirmation exists for a yes to answer.
        // A normal end qualifies, and so does the step cap or a cut-off reply with nothing written (a step that ends in tool calls is cut short whatever text it has): the cart may have changed with no preview.
        const lastStep = steps.at(-1)!;
        const cutShort =
          (finishReason === "tool-calls" || (finishReason === "length" && !lastStep.text.trim())) &&
          !preview &&
          !cancelOf(lastStep) &&
          !lastStep.toolCalls.some((c) => c.toolName === "ask_user");
        // A preview the model made in the same step as a later cart change is void too, whatever the finish reason.
        if ((finishReason === "stop" || cutShort || preview) && cartChangedAfterPreview(steps) && (await viewCart(opts.userId)).items.length > 0) {
          writer.write({ type: "start-step" });
          const auto = await codeToolCall(writer, mcp, "preview_order", {}, signal);
          writer.write({ type: "finish-step" });
          if (auto.isError) {
            previewFailed = true;
            // A preview from earlier in the turn is void now: the cart changed after it.
            preview = undefined;
            writeText(writer, `I couldn't prepare the order summary: ${errorOf(auto).message ?? "unknown error"}`);
            // A model-written reply is the summary only when the model wrote one after its last tool call; a cut-off turn never has one.
          } else if (appWritesReply || cutShort || !lastStep.text.trim()) preview = auto;
        }
        // A cut-off turn that previewed and then kept calling tools still owes the user that summary: its confirmation is live.
        if (cutShort && !preview && !previewFailed && !cartChangedAfterPreview(steps)) preview = steps.map((s) => previewOf(s)).findLast((p) => p !== undefined);
        if (preview) {
          writeText(writer, String(preview.structuredContent?.message_for_user ?? ""));
          // The model warns about allergens Twiggy's data does not track; a summary that code writes must say it instead.
          if (profile.untracked_allergens.length > 0) writeText(writer, untrackedCaution(profile.untracked_allergens));
          // A part for the screen only: convertToModelMessages drops data parts, so the model never reads it.
          const alternatives = await choicesFor(opts.userId, preview.structuredContent as unknown as Preview, steps.flatMap((s) => s.toolResults));
          if (alternatives) writer.write({ type: "data-alternatives", data: alternatives });
        }
        if (cutShort && !previewFailed) writeText(writer, preview ? CUT_SHORT_WITH_SUMMARY : CUT_SHORT);
        const cancel = cancelOf(steps.at(-1)!);
        // Not every provider ends a turn with words (a stop with no text, a content filter): the user still gets a reply.
        // Words from an earlier step, or the error the user already sees, are that reply.
        const silent =
          !cutShort && !preview && !cancel && !previewFailed && !errorShown && finishReason !== "error" &&
          !steps.some((s) => s.text.trim()) && !lastStep.toolCalls.some((c) => c.toolName === "ask_user");
        // A model that stops right after a refused call leaves the user with nothing to act on; the refusal itself is the reply.
        // Only the model's last round of calls counts: an older refusal it already moved past is stale.
        const refused = silent ? (steps.findLast((s) => s.toolCalls.length > 0)?.toolResults.findLast((r) => (r.output as CallResult).isError)?.output as CallResult | undefined) : undefined;
        if (silent) writeText(writer, refused?.isError && errorOf(refused).message ? `I couldn't finish that: ${errorOf(refused).message}` : NO_REPLY);
        if (cancel) writeText(writer, String(cancel.structuredContent?.message_for_user ?? errorOf(cancel).message ?? "I couldn't find that order."));
        const costs = steps.map((s) => (s.providerMetadata?.openrouter as { usage?: { cost?: number } } | undefined)?.usage?.cost);
        const known = costs.filter((c): c is number => typeof c === "number");
        const stats: TurnStats = {
          ...turnStats(model, steps.length),
          usage,
          ...(usage.inputTokenDetails.cacheReadTokens !== undefined ? { cachedInputTokens: usage.inputTokenDetails.cacheReadTokens } : {}),
          ...(known.length > 0 ? { costUsd: known.reduce((a, b) => a + b, 0) } : {}),
        };
        opts.onStats?.(stats);
        writer.write({ type: "message-metadata", messageMetadata: metadataOf(stats) });
        writer.write({ type: "finish", finishReason: preview || cancel || previewFailed || cutShort || silent ? "stop" : finishReason });
      } finally {
        stopWaitStatus?.();
        await mcp.close();
      }
    },
    onError: (error) => {
      console.error("genie turn failed", error);
      return deadline.aborted ? TOO_SLOW : "Genie hit a problem. Please try again.";
    },
  });
}
