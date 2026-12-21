import { HIGH_VALUE_THRESHOLD_INR } from "./constants";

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

export type ReconfirmReason = "above_2000" | "over_budget";

/** Why an order needs a second explicit confirmation before it can be placed. */
export function reconfirmReasons(totalInr: number, budgetInr: number | null | undefined): ReconfirmReason[] {
  const reasons: ReconfirmReason[] = [];
  if (totalInr > HIGH_VALUE_THRESHOLD_INR) reasons.push("above_2000");
  if (budgetInr != null && totalInr > budgetInr) reasons.push("over_budget");
  return reasons;
}

export function describeReconfirm(totalInr: number, budgetInr: number | null | undefined, reasons: readonly ReconfirmReason[]): string {
  const parts: string[] = [];
  if (reasons.includes("above_2000")) parts.push(`₹${totalInr} is above ₹${HIGH_VALUE_THRESHOLD_INR}`);
  if (reasons.includes("over_budget") && budgetInr != null) parts.push(`₹${totalInr} is over the user's ₹${budgetInr} budget`);
  return parts.join(" and ");
}
