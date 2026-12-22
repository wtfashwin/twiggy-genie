"use client";

import { Badge, cn } from "../ui";
import { GUARDRAIL_CODES, outcome, toolError, type ToolView } from "./parts";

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
