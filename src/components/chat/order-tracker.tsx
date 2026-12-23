"use client";

import { useEffect, useRef, useState, type Ref } from "react";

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

/** A cancelled order is final: an older event that arrives after the cancel never brings the old status back. */
export const newerView = (current: OrderView | undefined, next: OrderView): OrderView => (current?.status === "CANCELLED" && next.status !== "CANCELLED" ? current : next);

/** Live order status over server-sent events (G3): the server pushes each change. */
export function useOrderStream(orderId: string): { view?: OrderView; problem?: string; show: (next: OrderView) => void } {
  const [view, setView] = useState<OrderView>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const source = new EventSource(`/api/orders/${orderId}/events`);
    source.addEventListener("status", (e) => {
      setProblem(undefined);
      setView((current) => newerView(current, JSON.parse((e as MessageEvent<string>).data) as OrderView));
    });
    source.addEventListener("end", () => source.close());
    // The server's named "error" event is a MessageEvent; a dropped connection is a plain Event and EventSource retries it.
    source.addEventListener("error", (e) => {
      const message = trackingProblem(e, source.readyState === EventSource.CLOSED);
      if (message) setProblem(message);
    });
    return () => source.close();
  }, [orderId]);
  return { view, problem, show: (next) => setView((current) => newerView(current, next)) };
}

/** A minute that lasts this many real seconds or more is close enough to real time that no demo note is needed. */
const REAL_TIME_SECONDS_PER_MINUTE = 55;

/**
 * The quote, the expected arrival and the pace, from fields the order view carries. `demo` is true when
 * a simulated minute is clearly shorter than a real one; then the wall-clock arrival is left out, so
 * only one clock is on screen. Nothing for a cancelled order or a view with no expected time.
 */
export function etaFacts(view: OrderView): { quoteMinutes: number; expectedAt: string; secondsPerMinute: number; demo: boolean } | undefined {
  if (view.status === "CANCELLED" || !view.expected_delivery_at || view.eta_minutes <= 0) return undefined;
  return { quoteMinutes: view.eta_minutes, expectedAt: view.expected_delivery_at, secondsPerMinute: view.seconds_per_minute, demo: view.seconds_per_minute < REAL_TIME_SECONDS_PER_MINUTE };
}

/** The card shown before the first status arrives, or when the connection fails. A problem is announced at once. */
export function TrackerNotice({ text, problem = false }: { text: string; problem?: boolean }) {
  return (
    <Card role={problem ? "alert" : "status"} className={cn("px-4 py-3 text-base", problem ? "text-red-700" : "text-stone-600")}>
      {text}
    </Card>
  );
}

/** A cancel failure is only true for the status it happened at. */
export const visibleNote = (note: { text: string; status: string } | undefined, status: string) => (note?.status === status ? note.text : undefined);

/**
 * Cancels, then fetches the cancelled card so it shows at once. Returns the failure text, or nothing on success.
 * A failed refresh is not a failed cancel: the stream delivers the cancelled view at its next check.
 */
export async function cancelAndRefresh(orderId: string, show: (next: OrderView) => void, request: typeof api = api): Promise<string | undefined> {
  try {
    await request(`/api/orders/${orderId}/cancel`, { method: "POST", body: { reason: "Cancelled from the order card" } });
  } catch (error) {
    return error instanceof Error ? error.message : "Could not cancel";
  }
  try {
    show(await request<OrderView>(`/api/orders/${orderId}`));
  } catch {
    // The order is cancelled; the live stream will say so.
  }
  return undefined;
}

const timeOnly = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

export function OrderTracker({ orderId, compact = false }: { orderId: string; compact?: boolean }) {
  const { view, problem, show } = useOrderStream(orderId);
  const [cancelling, setCancelling] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<{ text: string; status: string }>();
  const statusRef = useRef<HTMLSpanElement>(null);
  if (!view) return <TrackerNotice text={problem ?? `Connecting to order ${orderId}…`} problem={Boolean(problem)} />;
  return (
    <OrderTrackerView
      view={view}
      compact={compact}
      problem={visibleNote(note, view.status) ?? problem}
      cancelling={cancelling}
      confirming={confirming}
      onAskCancel={() => setConfirming(true)}
      onKeep={() => setConfirming(false)}
      statusRef={statusRef}
      onCancel={async () => {
        setCancelling(true);
        setNote(undefined);
        const failure = await cancelAndRefresh(orderId, show);
        if (failure) setNote({ text: failure, status: view.status });
        setCancelling(false);
        setConfirming(false);
        // The buttons that held focus are gone; the status line is the next place to read.
        requestAnimationFrame(() => statusRef.current?.focus());
      }}
    />
  );
}

interface TrackerViewProps {
  view: OrderView;
  compact?: boolean;
  problem?: string;
  cancelling?: boolean;
  /** True after the first tap on Cancel: the card asks once before it cancels. */
  confirming?: boolean;
  onAskCancel?: () => void;
  onKeep?: () => void;
  onCancel?: () => void;
  /** Where focus goes when a card action finishes and its buttons disappear. */
  statusRef?: Ref<HTMLSpanElement>;
}

export function OrderTrackerView({ view, compact = false, problem, cancelling = false, confirming = false, onAskCancel, onKeep, onCancel, statusRef }: TrackerViewProps) {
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
        <ol className="grid gap-2 px-4 py-3 sm:grid-cols-5 sm:gap-1">
          {STEPS.map((s) => (
            <li key={s} className="flex items-center gap-2 sm:flex-col sm:items-stretch sm:gap-1.5">
              <span className={cn("size-3 shrink-0 rounded-full transition-colors duration-500 motion-reduce:transition-none sm:h-1.5 sm:w-auto", reached.has(s) && !cancelled ? "bg-orange-500" : "bg-stone-200")} />
              <span className={cn("text-base", reached.has(s) ? "text-stone-800" : "text-stone-600")}>{LABEL[s]}</span>
            </li>
          ))}
        </ol>
      )}
      <p role="status" className="sr-only">
        Order is now {LABEL[view.status]}
      </p>
      <div className="flex items-center justify-between gap-3 border-t border-stone-100 px-4 py-2.5 text-base text-stone-600">
        <span ref={statusRef} tabIndex={-1} className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700">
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
        {view.can_cancel && !confirming && (
          <Button size="sm" variant="danger" onClick={onAskCancel}>
            Cancel{view.refund_if_cancelled_now_inr < view.total_inr ? ` (refund ${inr(view.refund_if_cancelled_now_inr)})` : ""}
          </Button>
        )}
      </div>
      {view.can_cancel && confirming && (
        <div className="grid gap-2 border-t border-stone-100 px-4 py-3 text-base">
          <p className="text-stone-800">
            Cancel this order? {view.refund_if_cancelled_now_inr < view.total_inr ? `You get ${inr(view.refund_if_cancelled_now_inr)} back, not ${inr(view.total_inr)}.` : `You get all ${inr(view.total_inr)} back.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" autoFocus disabled={cancelling} onClick={onKeep}>
              Keep order
            </Button>
            <Button size="sm" variant="danger" disabled={cancelling} onClick={onCancel}>
              {cancelling ? "Cancelling…" : "Yes, cancel"}
            </Button>
          </div>
        </div>
      )}
      {facts && view.status !== "DELIVERED" && (
        <p className="border-t border-stone-100 px-4 py-2.5 text-base text-stone-600">
          {facts.demo
            ? `Demo speed: 1 minute passes in ${facts.secondsPerMinute} seconds. Quoted ${facts.quoteMinutes} min.`
            : `Quoted ${facts.quoteMinutes} min. Arrives about ${timeOnly(facts.expectedAt)}.`}
        </p>
      )}
    </Card>
  );
}
