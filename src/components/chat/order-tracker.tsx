"use client";

import { useEffect, useState } from "react";

import type { OrderView } from "@/core/schemas";

import { api } from "../api";
import { trackingProblem } from "./live";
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
    // The server's named "error" event is a MessageEvent; a dropped connection is a plain Event and EventSource retries it.
    source.addEventListener("error", (e) => {
      const message = trackingProblem(e, source.readyState === EventSource.CLOSED);
      if (message) setProblem(message);
    });
    return () => source.close();
  }, [orderId]);
  return { view, problem };
}

/**
 * The quote, the expected arrival and the demo pace, all from fields the order view already has.
 * Real seconds per simulated minute = (expected - placed) / quote. Nothing for a cancelled order,
 * or when the view carries no expected time (nothing is guessed).
 */
export function etaFacts(view: OrderView): { quoteMinutes: number; expectedAt: string; secondsPerMinute: number } | undefined {
  if (view.status === "CANCELLED" || !view.expected_delivery_at || view.eta_minutes <= 0) return undefined;
  const realSeconds = (Date.parse(view.expected_delivery_at) - Date.parse(view.placed_at)) / 1000;
  if (!Number.isFinite(realSeconds) || realSeconds <= 0) return undefined;
  const secondsPerMinute = Math.round((realSeconds / view.eta_minutes) * 100) / 100;
  return { quoteMinutes: view.eta_minutes, expectedAt: view.expected_delivery_at, secondsPerMinute };
}

/** A cancel failure is only true for the status it happened at. */
export const visibleNote = (note: { text: string; status: string } | undefined, status: string) => (note?.status === status ? note.text : undefined);

const timeOnly = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

export function OrderTracker({ orderId, compact = false }: { orderId: string; compact?: boolean }) {
  const { view, problem } = useOrderStream(orderId);
  const [cancelling, setCancelling] = useState(false);
  const [note, setNote] = useState<{ text: string; status: string }>();
  if (!view) return <Card className="px-4 py-3 text-base text-stone-500">{problem ?? `Connecting to order ${orderId}…`}</Card>;
  return (
    <OrderTrackerView
      view={view}
      compact={compact}
      problem={visibleNote(note, view.status) ?? problem}
      cancelling={cancelling}
      onCancel={async () => {
        setCancelling(true);
        setNote(undefined);
        try {
          await api(`/api/orders/${orderId}/cancel`, { method: "POST", body: { reason: "Cancelled from the order card" } });
          setNote(undefined);
        } catch (error) {
          setNote({ text: error instanceof Error ? error.message : "Could not cancel", status: view.status });
        } finally {
          setCancelling(false);
        }
      }}
    />
  );
}

export function OrderTrackerView({ view, compact = false, problem, cancelling = false, onCancel }: { view: OrderView; compact?: boolean; problem?: string; cancelling?: boolean; onCancel?: () => void }) {
  const facts = etaFacts(view);
  const reached = new Set(view.timeline.map((t) => t.status));
  const cancelled = view.status === "CANCELLED";
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2.5">
        <div className="text-base font-medium">
          {view.restaurant.name} · <span className="tabular">{inr(view.total_inr)}</span>
        </div>
        <Badge tone={cancelled ? "red" : view.status === "DELIVERED" ? "green" : "orange"}>{LABEL[view.status]}</Badge>
      </div>
      {!compact && (
        <ol className="grid grid-cols-5 gap-1 px-4 py-3">
          {STEPS.map((s) => (
            <li key={s} className="flex flex-col gap-1.5">
              <span className={cn("h-1.5 rounded-full transition-colors duration-500", reached.has(s) && !cancelled ? "bg-orange-500" : "bg-stone-200")} />
              <span className={cn("text-base", reached.has(s) ? "text-stone-800" : "text-stone-600")}>{LABEL[s]}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-stone-100 px-4 py-2.5 text-base text-stone-600">
        <span>
          {cancelled
            ? `Cancelled. Refund ${inr(view.refund_inr ?? 0)}.`
            : view.status === "DELIVERED"
              ? "Delivered. Enjoy your meal!"
              : `About ${view.eta_remaining_minutes} min to go`}
          {problem && (
            <span role="alert" className="ml-2 text-red-700">
              {problem}
            </span>
          )}
        </span>
        {view.can_cancel && (
          <Button
            size="sm"
            variant="danger"
            disabled={cancelling}
            onClick={onCancel}
          >
            Cancel{view.refund_if_cancelled_now_inr < view.total_inr ? ` (refund ${inr(view.refund_if_cancelled_now_inr)})` : ""}
          </Button>
        )}
      </div>
      {facts && view.status !== "DELIVERED" && (
        <p className="border-t border-stone-100 px-4 py-2.5 text-base text-stone-600">
          Quoted {facts.quoteMinutes} min. Arrives about {timeOnly(facts.expectedAt)}. This demo runs faster than real time: 1 minute here lasts {facts.secondsPerMinute} seconds.
        </p>
      )}
    </Card>
  );
}
