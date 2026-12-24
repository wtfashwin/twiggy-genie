import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { UIMessage } from "ai";

import { AlternativesSchema, type Alternatives } from "@/core/alternatives";
import { endsWithQuestion } from "@/core/question";
import { getDb } from "@/server/db/client";
import { carts, confirmations } from "@/server/db/schema";

/** A preview that is still valid for the current cart, waiting for the user's yes. */
export interface PendingPreview {
  confirmationId: string;
  totalInr: number;
  /** place_order already asked for a second confirmation of this preview. */
  armed: boolean;
}

export async function loadPendingPreview(userId: string): Promise<PendingPreview | undefined> {
  const db = await getDb();
  const now = new Date();
  const [conf] = await db
    .select()
    .from(confirmations)
    .where(and(eq(confirmations.userId, userId), isNull(confirmations.usedAt), gt(confirmations.expiresAt, now)))
    .orderBy(desc(confirmations.createdAt))
    .limit(1);
  if (!conf) return undefined;
  const [cart] = await db.select({ version: carts.version }).from(carts).where(eq(carts.userId, userId));
  if (!cart || cart.version !== conf.cartVersion) return undefined;
  return { confirmationId: conf.id, totalInr: conf.totalInr, armed: Boolean(conf.armedAt) };
}

interface ToolPartView {
  toolName: string;
  /** Called by Twiggy's code (a gate), not by the model. */
  byApp: boolean;
  input: Record<string, unknown> | undefined;
  output: { isError?: boolean; structuredContent?: Record<string, unknown> } | undefined;
}

/** Reads static (`tool-<name>`) and dynamic (MCP) tool parts uniformly. */
export function toolParts(message: UIMessage): ToolPartView[] {
  const out: ToolPartView[] = [];
  for (const part of message.parts as Array<Record<string, unknown>>) {
    const type = String(part.type);
    const toolName = type === "dynamic-tool" ? String(part.toolName) : type.startsWith("tool-") ? type.slice(5) : undefined;
    if (!toolName) continue;
    out.push({
      toolName,
      byApp: String(part.toolCallId).startsWith("code-"),
      input: part.input as ToolPartView["input"],
      output: part.output as ToolPartView["output"],
    });
  }
  return out;
}

export function lastUserText(messages: readonly UIMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user");
  if (!last) return "";
  return (last.parts as Array<{ type: string; text?: string }>)
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join(" ")
    .trim();
}

/** A swap that code refused: its swap_cart_dish failed and nothing changed, so the preview before it is still the one on screen. */
const refusedSwap = (message: UIMessage) => toolParts(message).some((p) => p.byApp && p.toolName === "swap_cart_dish" && p.output?.isError);

/** The assistant message whose preview the user is looking at: the newest one, not counting refused swaps. */
function previewOnScreen(messages: readonly UIMessage[]): UIMessage | undefined {
  return messages.findLast((m) => m.role === "assistant" && !refusedSwap(m));
}

/**
 * True when the message ends on an ask_user call, so a "yes" answers that question, not the summary above it. A question in
 * text after the summary is the model's own confirmation question (rule 4 asks for it when the app does not write the reply),
 * so it keeps the gate.
 */
function endsOnOtherQuestion(message: UIMessage): boolean {
  const end = message.parts.at(-1) as { type: string; toolName?: string } | undefined;
  return end?.type === "tool-ask_user" || (end?.type === "dynamic-tool" && end.toolName === "ask_user");
}

/** True when the latest assistant message showed this preview, or asked to re-confirm it, so a "yes" answers it. */
export function awaitsYesFor(messages: readonly UIMessage[], confirmationId: string): boolean {
  const last = previewOnScreen(messages);
  if (!last || endsOnOtherQuestion(last)) return false;
  return toolParts(last).some(
    (p) =>
      (p.toolName === "preview_order" && p.output?.structuredContent?.confirmation_id === confirmationId) ||
      (p.toolName === "place_order" && p.input?.confirmation_id === confirmationId),
  );
}

/** True when the latest assistant message is the question that asked to re-confirm this preview, so only then does a "yes" answer that question. */
export function reconfirmAsked(messages: readonly UIMessage[], confirmationId: string): boolean {
  const last = previewOnScreen(messages);
  return last !== undefined && toolParts(last).some((p) => p.toolName === "place_order" && p.input?.confirmation_id === confirmationId);
}

/** True when the message on screen has a summary and a confirmation, or the question that asked to re-confirm one, so a plain "yes" was meant for it even if the cart has changed or the order was placed since. */
export function showsPreview(messages: readonly UIMessage[]): boolean {
  const last = previewOnScreen(messages);
  return (
    last !== undefined &&
    toolParts(last).some(
      (p) =>
        (p.toolName === "preview_order" && !p.output?.isError && typeof p.output?.structuredContent?.confirmation_id === "string") ||
        (p.toolName === "place_order" && p.output?.isError && typeof p.input?.confirmation_id === "string"),
    )
  );
}

/** Parts whose own gate answers a "yes": the summary, the re-confirm question, the cancel question and the model's question with options. */
const ANSWERED_BY_PART = ["preview_order", "place_order", "cancel_order", "ask_user"];

/**
 * True when the message on screen asks the user in plain text to confirm or place an order and holds none of the parts above
 * (a lookup before the question does not count), so a "yes" meant that text, which carries no confirmation code can place.
 */
export function asksConfirmInText(messages: readonly UIMessage[]): boolean {
  const last = previewOnScreen(messages);
  return last !== undefined && !toolParts(last).some((p) => ANSWERED_BY_PART.includes(p.toolName)) && confirmsInText(last);
}

/** The words that ask the user to confirm or place an order. */
function confirmsInText(message: UIMessage): boolean {
  const text = (message.parts as Array<{ type: string; text?: string }>).map((p) => (p.type === "text" ? (p.text ?? "") : "")).join(" ");
  return /\b(confirm|reply yes|say yes|place (it|the order|this order))\b/i.test(text);
}

/**
 * True when the message asks the user a clarifying question in plain text: it ends on a question, and holds none of the parts
 * above and no request to confirm, which have their own gate. The question then uses up the one Genie may ask.
 */
export function askedInText(message: UIMessage): boolean {
  const end = message.parts.at(-1) as { type: string; text?: string } | undefined;
  return end?.type === "text" && !toolParts(message).some((p) => ANSWERED_BY_PART.includes(p.toolName)) && !confirmsInText(message) && endsWithQuestion(end.text ?? "");
}

/** True when the message on screen is the app's "Order placed" reply, so a "yes" after it has nothing left to answer. */
export function showsPlacedOrder(messages: readonly UIMessage[]): boolean {
  const last = previewOnScreen(messages);
  return last !== undefined && toolParts(last).some((p) => p.toolName === "place_order" && !p.output?.isError && p.output?.structuredContent?.status === "PLACED");
}

/** The dish the user tapped "Pick this instead" for. It rides in the message metadata, not the text, so typing "swap to X" never counts. */
export function swapRequest(messages: readonly UIMessage[]): string | undefined {
  const last = messages.findLast((m) => m.role === "user");
  const id = (last?.metadata as { swap?: { dish_id?: unknown } } | undefined)?.swap?.dish_id;
  return typeof id === "string" && id.trim() && id.length <= 40 ? id.trim().toUpperCase() : undefined;
}

/** The choices the latest assistant message offered, when it offered any. Client-sent, so it is checked and used for display only. */
export function offeredChoices(messages: readonly UIMessage[]): Alternatives | undefined {
  const last = messages.findLast((m) => m.role === "assistant");
  const part = last?.parts.find((p) => p.type === "data-alternatives") as { data?: unknown } | undefined;
  const parsed = AlternativesSchema.safeParse(part?.data);
  return parsed.success ? parsed.data : undefined;
}

/** Status of a cancel_order result that only asks the user; nothing is cancelled yet. */
export const CANCEL_PENDING = "CANCEL_PENDING";

/** The order whose cancellation the latest assistant message asked the user to confirm, so a "yes" answers it. */
export function pendingCancelFor(messages: readonly UIMessage[]): string | undefined {
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  const hit = last && toolParts(last).findLast((p) => p.toolName === "cancel_order" && p.output?.structuredContent?.status === CANCEL_PENDING);
  const id = hit?.output?.structuredContent?.order_id;
  return typeof id === "string" ? id : undefined;
}

/** Clarifying questions asked, by ask_user or in plain text, since the last placed or cancelled order. Genie gets one per task. */
export function clarificationsUsed(messages: readonly UIMessage[]): number {
  let count = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of toolParts(m)) {
      const status = p.output?.structuredContent?.status;
      if ((p.toolName === "place_order" && status === "PLACED") || (p.toolName === "cancel_order" && status === "CANCELLED")) count = 0;
      if (p.toolName === "ask_user") count += 1;
    }
    if (askedInText(m)) count += 1;
  }
  return count;
}
