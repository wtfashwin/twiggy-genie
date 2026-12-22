"use client";

import { useEffect, useState } from "react";

import type { CartView } from "@/core/schemas";

import { api } from "../api";
import { Badge, Button, Card, inr } from "../ui";

// Inlined at build time. Default 5 seconds.
const POLL_MS = Math.max(1, Number(process.env.NEXT_PUBLIC_CART_POLL_SECONDS) || 5) * 1000;

/**
 * The live cart. Refreshes after every Genie turn and polls while the tab is visible, so changes
 * made from another client (Claude Desktop, Cursor) show up here too.
 */
export function CartPanel({ refreshKey }: { refreshKey: string }) {
  const [cart, setCart] = useState<CartView>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // One request at a time: the next poll starts after the last one ends, so a slow server
    // never piles up requests, and a request that hangs is cut off after three intervals so the
    // loop keeps going. A Genie turn or Refresh restarts the loop.
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (first: boolean) => {
      const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(POLL_MS * 3)]);
      if (first || document.visibilityState === "visible") await api<CartView>("/api/cart", { signal }).then(setCart, () => undefined);
      if (!ac.signal.aborted) timer = setTimeout(() => void poll(false), POLL_MS);
    };
    void poll(true);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [refreshKey, tick]);

  const change = async (dishId: string, quantity: number) => {
    setCart(await api<CartView>(`/api/cart/items/${dishId}`, { method: "PATCH", body: { quantity } }));
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2.5">
        <h2 className="text-[13px] font-medium">Your cart</h2>
        {cart && cart.items.length > 0 && (
          <button className="inline-flex min-h-11 items-center text-sm text-stone-600 hover:text-stone-800" onClick={async () => setCart(await api<CartView>("/api/cart", { method: "DELETE" }))}>
            Clear
          </button>
        )}
      </div>
      {!cart ? (
        <p className="px-4 py-6 text-sm text-stone-400">Loading…</p>
      ) : cart.items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-stone-500">Empty. Ask Genie for something to eat.</p>
      ) : (
        <>
          <div className="px-4 pt-3 text-[13px] font-medium text-stone-800">{cart.restaurant?.name}</div>
          <ul className="divide-y divide-stone-100 px-4 text-sm">
            {cart.items.map((item) => (
              <li key={item.dish_id} className="flex items-center gap-2 py-2">
                <span className="flex-1 leading-tight">
                  {item.name}
                  <span className="block text-xs text-stone-400">
                    {inr(item.price_inr)} · spice {item.spice_level}/5
                  </span>
                </span>
                <span className="flex items-center rounded-md border border-stone-200">
                  <button aria-label={`One less ${item.name}`} className="h-7 w-7 text-stone-600 hover:bg-stone-50" onClick={() => change(item.dish_id, item.qty - 1)}>
                    −
                  </button>
                  <span className="tabular w-6 text-center text-[13px]">{item.qty}</span>
                  <button aria-label={`One more ${item.name}`} className="h-7 w-7 text-stone-600 hover:bg-stone-50" onClick={() => change(item.dish_id, item.qty + 1)}>
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <div className="grid gap-1 border-t border-stone-100 px-4 py-3 text-[13px] text-stone-600">
            <div className="flex justify-between text-sm font-semibold text-stone-900">
              <span>Total</span>
              <span className="tabular">{inr(cart.total_inr)}</span>
            </div>
            {cart.eta && (
              <div className="flex justify-between">
                <span>ETA</span>
                <span className="tabular">~{cart.eta.total_minutes} min</span>
              </div>
            )}
            <div className="mt-1 flex flex-wrap gap-1.5">
              {cart.budget_inr !== undefined && <Badge tone={cart.within_budget ? "green" : "amber"}>{cart.within_budget ? "within" : "over"} {inr(cart.budget_inr)} budget</Badge>}
              {cart.high_value && <Badge tone="amber">needs a 2nd yes</Badge>}
              {cart.constraints.max_total_inr !== undefined && <Badge tone="blue">limit {inr(cart.constraints.max_total_inr)}</Badge>}
              {cart.constraints.max_eta_minutes !== undefined && <Badge tone="blue">≤ {cart.constraints.max_eta_minutes} min</Badge>}
            </div>
            {cart.notes.map((n) => (
              <p key={n} className="text-xs text-amber-800">
                {n}
              </p>
            ))}
          </div>
        </>
      )}
      <div className="border-t border-stone-100 px-4 py-2 text-[11px] text-stone-400">
        <Button variant="ghost" size="sm" className="h-6 px-1 text-[11px]" onClick={() => setTick((t) => t + 1)}>
          Refresh
        </Button>
        Updates from other AI clients appear here.
      </div>
    </Card>
  );
}
