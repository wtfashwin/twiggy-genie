"use client";

import { Badge, cn, inr } from "../ui";
import { GUARDRAIL_CODES, toolError, type ToolView } from "./parts";

function args(view: ToolView): string {
  const a = view.input;
  const bits: string[] = [];
  if (a.query) bits.push(`“${String(a.query)}”`);
  if (a.cuisine) bits.push(String(a.cuisine));
  if (a.restaurant_id) bits.push(String(a.restaurant_id));
  if (a.dish_id) bits.push(`${String(a.dish_id)}${a.quantity !== undefined ? ` × ${String(a.quantity)}` : ""}`);
  if (a.max_price) bits.push(`≤ ₹${String(a.max_price)}`);
  if (a.max_total_inr) bits.push(`total ≤ ₹${String(a.max_total_inr)}`);
  if (a.max_eta_minutes) bits.push(`≤ ${String(a.max_eta_minutes)} min`);
  if (a.veg) bits.push("veg");
  if (a.min_spice !== undefined) bits.push(`spice ≥ ${String(a.min_spice)}`);
  if (a.max_spice !== undefined) bits.push(`spice ≤ ${String(a.max_spice)}`);
  if (a.confirmation_id) bits.push(String(a.confirmation_id).slice(0, 12) + "…");
  if (a.reconfirmed) bits.push("reconfirmed");
  if (a.question) bits.push(`“${String(a.question)}”`);
  return bits.join(" · ");
}

function outcome(view: ToolView): string {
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
      return `preview ${inr(Number(data.total_inr ?? 0))}`;
    case "place_order":
      return `order ${String(data.order_id)} placed`;
    case "track_order":
      return String(data.status ?? "");
    case "cancel_order":
      return `cancelled, refund ${inr(Number(data.refund_inr ?? 0))}`;
    default:
      return "";
  }
}

/** One readable line per tool call; click to see the exact input and output. */
export function ToolTrace({ view }: { view: ToolView }) {
  const running = view.state === "input-streaming" || view.state === "input-available";
  const error = toolError(view.result) ?? (view.errorText ? { code: "ERROR", message: view.errorText } : undefined);
  const guardrail = error && GUARDRAIL_CODES.has(error.code);
  const ms = view.result?._meta?.["twiggy/ms"];
  return (
    <details className="group rounded-lg border border-stone-200 bg-stone-50/70 text-[12.5px] open:bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 text-stone-600 select-none">
        <span className={cn("size-1.5 shrink-0 rounded-full", running ? "animate-pulse bg-amber-500" : error ? "bg-red-500" : "bg-emerald-500")} />
        <code className="font-mono text-[12px] text-stone-800">{view.name}</code>
        {view.byApp && <Badge tone="blue">by Twiggy app</Badge>}
        <span className="truncate text-stone-500">{args(view)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {guardrail && <Badge tone="red">guardrail: {error.code}</Badge>}
          {error && !guardrail && <Badge tone="amber">{error.code}</Badge>}
          {!error && !running && <span className="text-stone-500">{outcome(view)}</span>}
          {typeof ms === "number" && <span className="tabular text-stone-400">{ms} ms</span>}
          <span className="text-stone-400 transition-transform group-open:rotate-90">›</span>
        </span>
      </summary>
      <div className="grid gap-2 border-t border-stone-200 px-2.5 py-2">
        {error && <p className="text-red-700">{error.message}</p>}
        <pre className="max-h-40 overflow-auto rounded bg-stone-100 p-2 font-mono text-[11px] text-stone-700">{JSON.stringify(view.input, null, 2)}</pre>
        {view.result && (
          <pre className="max-h-64 overflow-auto rounded bg-stone-100 p-2 font-mono text-[11px] text-stone-700">
            {JSON.stringify(view.result.structuredContent ?? error ?? view.result, null, 2)}
          </pre>
        )}
      </div>
    </details>
  );
}
