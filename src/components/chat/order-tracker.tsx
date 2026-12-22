"use client";

import { useEffect, useState } from "react";

import type { OrderView } from "@/core/schemas";

import { api } from "../api";
import { Badge, Button, Card, cn, inr } from "../ui";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const LABEL: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

/** Live order status over server-sent events (G3): the server pushes each change. */
export function useOrderStream(orderId: string): { view?: OrderView; problem?: string } {
  const [view, setView] = useState<OrderView>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const source = new EventSource(`/api/orders/${orderId}/events`);
    source.addEventListener("status", (e) => {
      setProblem(undefined);
      setView(JSON.parse((e as MessageEvent<string>).data) as OrderView);
    });
    source.addEventListener("end", () => source.close());
    // The server's named "error" event is a MessageEvent; a dropped connection is a plain Event.
    // Either way EventSource reconnects after the server's `retry` delay, so only say so.
    source.addEventListener("error", (e) => {
      if (!(e instanceof MessageEvent)) return;
      setProblem((JSON.parse(e.data as string) as { message?: string }).message ?? "Live tracking failed; reconnecting.");
    });
    return () => source.close();
  }, [orderId]);
  return { view, problem };
}

export function OrderTracker({ orderId, compact = false }: { orderId: string; compact?: boolean }) {
  const { view, problem } = useOrderStream(orderId);
  const [cancelling, setCancelling] = useState(false);
  const [note, setNote] = useState<string>();
  if (!view) return <Card className="px-4 py-3 text-sm text-stone-500">{problem ?? `Connecting to order ${orderId}…`}</Card>;
  const reached = new Set(view.timeline.map((t) => t.status));
  const cancelled = view.status === "CANCELLED";
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2.5">
        <div className="text-[13px] font-medium">
          {view.restaurant.name} · <span className="tabular">{inr(view.total_inr)}</span>
        </div>
        <Badge tone={cancelled ? "red" : view.status === "DELIVERED" ? "green" : "orange"}>{LABEL[view.status]}</Badge>
      </div>
      {!compact && (
        <ol className="grid grid-cols-5 gap-1 px-4 py-3">
          {STEPS.map((s) => (
            <li key={s} className="flex flex-col gap-1.5">
              <span className={cn("h-1.5 rounded-full transition-colors duration-500", reached.has(s) && !cancelled ? "bg-orange-500" : "bg-stone-200")} />
              <span className={cn("text-[11px]", reached.has(s) ? "text-stone-800" : "text-stone-400")}>{LABEL[s]}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-stone-100 px-4 py-2.5 text-[13px] text-stone-600">
        <span>
          {cancelled
            ? `Cancelled. Refund ${inr(view.refund_inr ?? 0)}.`
            : view.status === "DELIVERED"
              ? "Delivered. Enjoy your meal!"
              : `About ${view.eta_remaining_minutes} min to go`}
          {(note ?? problem) && <span className="ml-2 text-red-700">{note ?? problem}</span>}
        </span>
        {view.can_cancel && (
          <Button
            size="sm"
            variant="danger"
            disabled={cancelling}
            onClick={async () => {
              setCancelling(true);
              try {
                await api(`/api/orders/${orderId}/cancel`, { method: "POST", body: { reason: "Cancelled from the order card" } });
              } catch (error) {
                setNote(error instanceof Error ? error.message : "Could not cancel");
              } finally {
                setCancelling(false);
              }
            }}
          >
            Cancel{view.refund_if_cancelled_now_inr < view.total_inr ? ` (refund ${inr(view.refund_if_cancelled_now_inr)})` : ""}
          </Button>
        )}
      </div>
    </Card>
  );
}
