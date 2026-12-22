"use client";

import { useEffect, useState } from "react";

import type { OrderView } from "@/core/schemas";
import { api } from "@/components/api";
import { OrderTracker } from "@/components/chat/order-tracker";
import { Nav } from "@/components/nav";
import { Badge, Card, inr, MeFailed } from "@/components/ui";
import { useMe } from "@/components/use-me";

const ACTIVE = new Set(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);

export default function OrdersPage() {
  const { me, failed, reload } = useMe();
  const [orders, setOrders] = useState<OrderView[]>();
  useEffect(() => {
    if (!me) return;
    let live = true;
    api<{ orders: OrderView[] }>("/api/orders").then((r) => live && setOrders(r.orders), () => undefined);
    return () => {
      live = false;
    };
  }, [me]);
  return (
    <>
      <Nav name={me?.account.name} />
      <main className="mx-auto grid w-full max-w-3xl gap-3 px-4 py-8">
        <h1 className="text-xl font-semibold tracking-tight">Orders</h1>
        {failed ? (
          <MeFailed onRetry={reload} />
        ) : !orders ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : orders.length === 0 ? (
          <p className="text-sm text-stone-500">No orders yet.</p>
        ) : (
          orders.map((o) =>
            ACTIVE.has(o.status) ? (
              <OrderTracker key={o.order_id} orderId={o.order_id} />
            ) : (
              <Card key={o.order_id} className="flex items-center justify-between px-4 py-3 text-sm">
                <div>
                  <div className="font-medium">{o.restaurant.name}</div>
                  <div className="text-xs text-stone-500">
                    {o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")} · {new Date(o.placed_at).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="tabular">{inr(o.total_inr)}</span>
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
