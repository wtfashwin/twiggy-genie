import type { UIMessage } from "ai";

import { inr } from "../ui";

export interface McpResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
  _meta?: Record<string, unknown>;
}

export interface ToolView {
  id: string;
  name: string;
  state: string;
  input: Record<string, unknown>;
  result?: McpResult;
  errorText?: string;
  /** Called by Twiggy's code (the order gate), not by the model. */
  byApp: boolean;
}

export interface ToolError {
  code: string;
  message: string;
  hint?: string;
  [key: string]: unknown;
}

type Part = UIMessage["parts"][number];

export function toolView(part: Part): ToolView | undefined {
  const p = part as unknown as { type: string; toolName?: string; toolCallId: string; state: string; input?: unknown; output?: unknown; errorText?: string };
  const name = p.type === "dynamic-tool" ? p.toolName : p.type.startsWith("tool-") ? p.type.slice(5) : undefined;
  if (!name) return undefined;
  return {
    id: p.toolCallId,
    name,
    state: p.state,
    input: (p.input ?? {}) as Record<string, unknown>,
    result: p.output as McpResult | undefined,
    errorText: p.errorText,
    byApp: p.toolCallId.startsWith("code-"),
  };
}

const TOOL_LABEL: Record<string, string> = {
  search_restaurants: "Looking for food",
  get_menu: "Reading a menu",
  add_to_cart: "Adding to your cart",
  update_cart_item: "Changing your cart",
  view_cart: "Checking your cart",
  clear_cart: "Emptying your cart",
  set_cart_constraints: "Setting your limits",
  preview_order: "Checking your order",
  place_order: "Placing your order",
  track_order: "Checking your order",
  cancel_order: "Cancelling your order",
  suggest_dishes: "Picking dishes for you",
  get_profile: "Reading your profile",
};
/** Wording for a call that finished well, where the running wording would read wrong. */
const DONE_LABEL: Record<string, string> = { place_order: "Order placed", preview_order: "Order preview ready" };
const TOOL_LABEL_FALLBACK = "Working on it";

/** Plain words for a tool call; the exact tool name stays inside the opened details. */
export const toolLabel = (name: string): string => TOOL_LABEL[name] ?? TOOL_LABEL_FALLBACK;

/** The chip title: the running wording while it works or when it failed, the finished wording after a good result. */
export const traceLabel = (name: string, finishedWell: boolean): string => (finishedWell ? DONE_LABEL[name] : undefined) ?? toolLabel(name);

/** One line of the call's key inputs. Some models send null for unused fields: null means not given. */
export function argSummary(view: ToolView): string {
  const a = view.input;
  const bits: string[] = [];
  if (a.query) bits.push(`“${String(a.query)}”`);
  if (a.cuisine) bits.push(String(a.cuisine));
  if (a.restaurant_id) bits.push(String(a.restaurant_id));
  if (a.dish_id) bits.push(`${String(a.dish_id)}${a.quantity != null ? ` × ${String(a.quantity)}` : ""}`);
  if (a.max_price) bits.push(`≤ ₹${String(a.max_price)}`);
  if (a.max_total_inr) bits.push(`total ≤ ₹${String(a.max_total_inr)}`);
  if (a.max_eta_minutes) bits.push(`≤ ${String(a.max_eta_minutes)} min`);
  if (a.veg) bits.push("veg");
  if (a.min_spice != null) bits.push(`spice ≥ ${String(a.min_spice)}`);
  if (a.max_spice != null) bits.push(`spice ≤ ${String(a.max_spice)}`);
  if (a.reconfirmed) bits.push("reconfirmed");
  if (a.question) bits.push(`“${String(a.question)}”`);
  return bits.join(" · ");
}

export function toolError(result: McpResult | undefined): ToolError | undefined {
  if (!result?.isError) return undefined;
  const text = result.content?.[0]?.text;
  if (text === undefined) return { code: "ERROR", message: "Tool failed" };
  try {
    return (JSON.parse(text) as { error?: ToolError }).error ?? { code: "ERROR", message: text };
  } catch {
    return { code: "ERROR", message: text };
  }
}

/** Refusals that come from Twiggy's guardrails (shown with a red badge in the trace). */
export const GUARDRAIL_CODES = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "RESTAURANT_CLOSED",
  "OUT_OF_STOCK",
  "OUT_OF_DELIVERY_AREA",
  "CONSTRAINT_VIOLATION",
  "CART_CHANGED",
  "CONFIRMATION_NOT_FOUND",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "RECONFIRMATION_REQUIRED",
]);

/** Short result text for the trace line; empty for tools without one. */
export function outcome(view: ToolView): string {
  const data = view.result?.structuredContent;
  if (!data) return "";
  switch (view.name) {
    case "search_restaurants": {
      const results = (data.results as unknown[]) ?? [];
      return results.length ? `${results.length} restaurant${results.length === 1 ? "" : "s"}` : String(data.no_match_reason ?? "no match");
    }
    case "get_menu":
      return `${(data.dishes as unknown[])?.length ?? 0} dishes for you`;
    case "add_to_cart":
    case "update_cart_item":
    case "view_cart":
    case "clear_cart":
      return `cart ${inr(Number(data.total_inr ?? 0))}`;
    case "preview_order":
      return inr(Number(data.total_inr ?? 0)); // the chip title already says preview
    case "place_order":
      return "";
    case "track_order":
      return String(data.status ?? "");
    case "cancel_order": // a result that only asks "are you sure?" has no refund yet
      return typeof data.refund_inr === "number" ? `cancelled, refund ${inr(data.refund_inr)}` : "";
    default:
      return "";
  }
}

export function textOf(message: UIMessage): string {
  return message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ");
}
