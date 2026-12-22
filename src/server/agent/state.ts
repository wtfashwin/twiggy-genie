import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { UIMessage } from "ai";

import { getDb } from "@/server/db/client";
import { carts, confirmations } from "@/server/db/schema";

/** A preview that is still valid for the current cart, waiting for the user's yes. */
export interface PendingPreview {
  confirmationId: string;
  totalInr: number;
  /** place_order already asked for a second confirmation of this preview. */
  armed: boolean;
  reasons: string[];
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
  return { confirmationId: conf.id, totalInr: conf.totalInr, armed: Boolean(conf.armedAt), reasons: conf.reconfirmReasons };
}

interface ToolPartView {
  toolName: string;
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

/** True when the latest assistant message showed this preview, or asked to re-confirm it, so a "yes" answers it. */
export function awaitsYesFor(messages: readonly UIMessage[], confirmationId: string): boolean {
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  if (!last) return false;
  return toolParts(last).some(
    (p) =>
      (p.toolName === "preview_order" && p.output?.structuredContent?.confirmation_id === confirmationId) ||
      (p.toolName === "place_order" && p.input?.confirmation_id === confirmationId),
  );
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

/** Clarifying questions asked since the last placed or cancelled order. Genie gets one per task. */
export function clarificationsUsed(messages: readonly UIMessage[]): number {
  let count = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of toolParts(m)) {
      const status = p.output?.structuredContent?.status;
      if ((p.toolName === "place_order" && status === "PLACED") || (p.toolName === "cancel_order" && status === "CANCELLED")) count = 0;
      if (p.toolName === "ask_user") count += 1;
    }
  }
  return count;
}
