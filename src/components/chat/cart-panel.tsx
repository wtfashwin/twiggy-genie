"use client";

import { useEffect, useState } from "react";

import type { CartView, GroupView } from "@/core/schemas";

import { api } from "../api";
import { Badge, Button, Card, cn, inr } from "../ui";
import { cartNotes } from "./page-rules";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700";

// Inlined at build time. Default 5 seconds.
const POLL_MS = Math.max(1, Number(process.env.NEXT_PUBLIC_CART_POLL_SECONDS) || 5) * 1000;

/**
 * The live cart. Refreshes after every Genie turn and polls while the tab is visible, so changes
 * made from another client (Claude Desktop, Cursor) show up here too.
 */
export function CartPanel({ refreshKey, onEdited }: { refreshKey: string; onEdited?: () => void }) {
  const [cart, setCart] = useState<CartView>();
  const [tick, setTick] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    // One request at a time: the next poll starts after the last one ends, so a slow server
    // never piles up requests, and a request that hangs is cut off after three intervals so the
    // loop keeps going. A Genie turn or Refresh restarts the loop.
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (first: boolean) => {
      const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(POLL_MS * 3)]);
      if (first || document.visibilityState === "visible") await api<CartView>("/api/cart", { signal }).then((fresh) => (setCart(fresh), setProblem(undefined)), () => undefined);
      if (!ac.signal.aborted) timer = setTimeout(() => void poll(false), POLL_MS);
    };
    void poll(true);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [refreshKey, tick]);

  // A failed change leaves the cart as it was and says what to do; the next success clears the message.
  const run = async (request: () => Promise<CartView>) => {
    setBusy(true);
    try {
      const next = await request();
      setCart(next);
      setProblem(undefined);
      onEdited?.();
      setTick((t) => t + 1); // restart the poll so an older in-flight read cannot overwrite this change
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That did not go through. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  // The link cannot be read back, so Copy link makes a new one: the old link stops working at once.
  const share = async () => {
    setBusy(true);
    try {
      const { share_url } = await api<{ share_url: string }>("/api/groups/share", { method: "POST", body: {} });
      await navigator.clipboard.writeText(share_url);
      setNotice("Link copied. Any earlier link no longer works.");
      setProblem(undefined);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That did not go through. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };
  const leave = async () => {
    setBusy(true);
    try {
      await api("/api/groups/leave", { method: "POST" });
      setNotice(undefined);
      setProblem(undefined);
      onEdited?.();
      setTick((t) => t + 1);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That did not go through. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <CartPanelView
      cart={cart}
      busy={busy}
      problem={problem}
      notice={notice}
      onShare={share}
      onLeave={leave}
      onChange={(dishId, quantity) => run(() => api<CartView>(`/api/cart/items/${dishId}`, { method: "PATCH", body: { quantity } }))}
      onClear={() => run(() => api<CartView>("/api/cart", { method: "DELETE" }))}
      onRefresh={() => setTick((t) => t + 1)}
    />
  );
}

/** What the cart looks like for one cart value. Pure, so it can be checked without a browser. */
export function CartPanelView({
  cart,
  busy = false,
  problem,
  notice,
  onChange,
  onClear,
  onRefresh,
  onShare,
  onLeave,
}: {
  cart?: CartView;
  busy?: boolean;
  problem?: string;
  notice?: string;
  onChange: (dishId: string, quantity: number) => void;
  onClear: () => void;
  onRefresh: () => void;
  onShare?: () => void;
  onLeave?: () => void;
}) {
  const group = cart?.group;
  const you = group?.members.find((m) => m.is_you)?.name;
  // In a group order a person changes only the dishes they added.
  const mine = (item: CartView["items"][number]) => group === undefined || item.added_by?.some((a) => a.name === you) === true;
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2.5">
        <h2 className="text-base font-medium">{group ? "Group cart" : "Your cart"}</h2>
        {cart && cart.items.length > 0 && (
          <button className={cn("inline-flex min-h-11 items-center rounded-md px-2 text-base text-stone-700 hover:text-stone-900 disabled:opacity-50", FOCUS)} disabled={busy} onClick={onClear}>
            Clear
          </button>
        )}
      </div>
      {group && <GroupSection group={group} busy={busy} notice={notice} onShare={onShare} onLeave={onLeave} />}
      {!cart ? (
        <p role="status" className="px-4 py-6 text-base text-stone-600">Loading your cart…</p>
      ) : cart.items.length === 0 ? (
        <p className="px-4 py-6 text-base text-stone-600">Your cart is empty. Ask Genie for something to eat.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-base font-medium text-stone-800">
            {cart.restaurant?.name}
            {cart.restaurant && !cart.restaurant.can_order && <Badge tone="red">{cart.restaurant.is_open ? "Does not deliver to you" : "Closed now"}</Badge>}
          </div>
          <ul className="divide-y divide-stone-100 px-4 text-base">
            {cart.items.map((item) => (
              <li key={item.dish_id} className="flex items-center gap-2 py-2">
                <span className="flex-1 leading-tight">
                  {item.name}
                  <span className="block text-base text-stone-600">
                    {inr(item.price_inr)} · spice {item.spice_level}/5
                  </span>
                  {item.added_by && item.added_by.length > 0 && <span className="block text-base text-stone-600">added by {item.added_by.map((a) => `${a.name} ×${a.qty}`).join(", ")}</span>}
                </span>
                <span className="flex items-center rounded-md border border-stone-500">
                  <button disabled={busy || !mine(item)} aria-label={`One less ${item.name}`} className={cn("size-11 rounded-md text-stone-700 hover:bg-stone-50 disabled:opacity-50", FOCUS)} onClick={() => onChange(item.dish_id, item.qty - 1)}>
                    −
                  </button>
                  <span aria-label={`${item.qty} in cart`} className="tabular w-8 text-center text-base">{item.qty}</span>
                  <button disabled={busy || !mine(item)} aria-label={`One more ${item.name}`} className={cn("size-11 rounded-md text-stone-700 hover:bg-stone-50 disabled:opacity-50", FOCUS)} onClick={() => onChange(item.dish_id, item.qty + 1)}>
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <div className="grid gap-1 border-t border-stone-100 px-4 py-3 text-base text-stone-600">
            <div className="flex justify-between text-base font-semibold text-stone-900">
              <span>Total</span>
              <span className="tabular">{inr(cart.total_inr)}</span>
            </div>
            {cart.eta && (cart.restaurant?.can_order ?? true) && (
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
            {cartNotes(cart).map((n) => (
              <p key={n} className="text-base text-amber-800">
                {n}
              </p>
            ))}
          </div>
        </>
      )}
      {problem && (
        <p role="alert" className="border-t border-stone-100 px-4 py-2 text-base text-red-700">
          {problem}
        </p>
      )}
      <div className="grid justify-items-start border-t border-stone-100 px-4 py-2 text-base text-stone-600">
        <Button variant="secondary" size="sm" onClick={onRefresh}>
          Refresh
        </Button>
        <p>Updates from other AI clients appear here.</p>
      </div>
    </Card>
  );
}

/** Who is in the group order, and the link and exit controls. The host can copy a new link and close the group; a friend can leave. */
function GroupSection({ group, busy, notice, onShare, onLeave }: { group: GroupView; busy: boolean; notice?: string; onShare?: () => void; onLeave?: () => void }) {
  const host = group.role === "host";
  return (
    <div className="grid gap-2 border-b border-stone-100 px-4 py-3 text-base text-stone-700">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="orange">Group order</Badge>
        <span>{group.members.length} of {group.max_members} people</span>
      </div>
      <p>
        {group.members.map((m) => `${m.name}${m.role === "host" ? " (host)" : ""}${m.is_you ? " (you)" : ""}`).join(", ")}
      </p>
      {!host && <p>Only the host can place this order.</p>}
      <div className="flex flex-wrap gap-2">
        {host && onShare && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={onShare}>
            Copy link
          </Button>
        )}
        {onLeave && (
          <Button variant={host ? "danger" : "secondary"} size="sm" disabled={busy} onClick={onLeave}>
            {host ? "Close group" : "Leave group"}
          </Button>
        )}
      </div>
      <p role="status">{notice ?? ""}</p>
    </div>
  );
}
