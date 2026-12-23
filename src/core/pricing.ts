export interface PricedLine {
  priceInr: number;
  qty: number;
}

export interface Totals {
  subtotalInr: number;
  deliveryFeeInr: 0;
  totalInr: number;
}

/** Menu prices include tax and delivery is free, so the total is the item subtotal. */
export function computeTotals(lines: readonly PricedLine[]): Totals {
  const subtotal = lines.reduce((sum, l) => sum + l.priceInr * l.qty, 0);
  return { subtotalInr: subtotal, deliveryFeeInr: 0, totalInr: subtotal };
}

/** Refund in whole rupees for a cancel at `share` of the total; halves round up. A recorded number only, no money moves. */
export function refundInr(totalInr: number, share: number): number {
  return Math.round(totalInr * share);
}

export const RECONFIRM_REASONS = ["high_value", "over_budget"] as const;
export type ReconfirmReason = (typeof RECONFIRM_REASONS)[number];

/** Why an order needs a second explicit confirmation before it can be placed. */
export function reconfirmReasons(totalInr: number, budgetInr: number | null | undefined, highValueThresholdInr: number): ReconfirmReason[] {
  const reasons: ReconfirmReason[] = [];
  if (totalInr > highValueThresholdInr) reasons.push("high_value");
  if (budgetInr != null && totalInr > budgetInr) reasons.push("over_budget");
  return reasons;
}

export function describeReconfirm(
  totalInr: number,
  budgetInr: number | null | undefined,
  reasons: readonly ReconfirmReason[],
  highValueThresholdInr: number,
  /** Who reads it: an agent ("the user's budget") or the user ("your budget"). */
  reader: "agent" | "user" = "agent",
): string {
  const parts: string[] = [];
  if (reasons.includes("high_value")) parts.push(`₹${totalInr} is above ₹${highValueThresholdInr}`);
  if (reasons.includes("over_budget") && budgetInr != null) parts.push(`₹${totalInr} is over ${reader === "user" ? "your" : "the user's"} ₹${budgetInr} budget`);
  return parts.join(" and ");
}
