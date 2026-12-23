"use client";

import { useEffect, useState } from "react";

import type { OrderView } from "@/core/schemas";
import { api } from "@/components/api";
import { OrderTracker } from "@/components/chat/order-tracker";
import { Nav } from "@/components/nav";
import { Badge, Button, Card, ErrorNote, inr, MeFailed } from "@/components/ui";
import { useMe } from "@/components/use-me";

/** A stable ref callback: runs once when the element mounts, so the first problem on the page takes focus. */
const focusOnMount = (el: HTMLElement | null) => el?.focus();

const ACTIVE = new Set(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);

export default function OrdersPage() {
  const { me, failed, reload } = useMe();
  const [orders, setOrders] = useState<OrderView[]>();
  const [listFailed, setListFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!me) return;
    let live = true;
    api<{ orders: OrderView[] }>("/api/orders").then(
      (r) => live && (setListFailed(false), setOrders(r.orders)),
      () => live && setListFailed(true),
    );
    return () => {
      live = false;
    };
  }, [me, attempt]);
  return (
    <>
      <Nav name={me?.account.name} />
      <main className="mx-auto grid w-full max-w-3xl gap-3 px-4 py-8 pb-[max(2rem,env(safe-area-inset-bottom))]">
        <h1 className="text-2xl font-semibold tracking-tight">Orders</h1>
        {failed ? (
          <MeFailed onRetry={reload} />
        ) : listFailed ? (
          <div role="alert" tabIndex={-1} ref={focusOnMount} className="grid justify-items-start gap-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700">
            <ErrorNote>We could not load your orders. Check your connection and try again.</ErrorNote>
            <Button type="button" variant="secondary" size="lg" onClick={() => (setListFailed(false), setAttempt((n) => n + 1))}>
              Try again
            </Button>
          </div>
        ) : !orders ? (
          <p role="status" className="text-base text-stone-600">
            Loading your orders…
          </p>
        ) : orders.length === 0 ? (
          <p className="text-base text-stone-600">No orders yet. Ask Genie for something to eat and it will show up here.</p>
        ) : (
          orders.map((o) =>
            ACTIVE.has(o.status) ? (
              <OrderTracker key={o.order_id} orderId={o.order_id} />
            ) : (
              <Card key={o.order_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-base">
                <div>
                  <div className="font-medium">{o.restaurant.name}</div>
                  <div className="text-base text-stone-600">
                    {o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")} · {new Date(o.placed_at).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="tabular">{inr(o.total_inr)}</span>
                  {o.status === "CANCELLED" && <span className="tabular text-stone-600">Refund {inr(o.refund_inr ?? 0)}</span>}
                  <Badge tone={o.status === "DELIVERED" ? "green" : "red"}>{o.status === "DELIVERED" ? "Delivered" : "Cancelled"}</Badge>
                </div>
              </Card>
            ),
          )
        )}
      </main>
    </>
  );
}
