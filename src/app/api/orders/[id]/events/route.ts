import { msUntilNextChange } from "@/core/simulator";
import { getConfig } from "@/server/config";
import { authed } from "@/server/guard";
import { findOrder, orderView } from "@/server/services/orders";

export const maxDuration = 60;

/** Resolves after `ms`, or at once when the client disconnects. Leaves no listener behind. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * Server-sent events with the order's status: one event per change, ending at DELIVERED or CANCELLED.
 * Status is derived from the schedule stored at placement, so the stream sleeps until the next
 * simulated minute instead of polling. It re-reads the row on every recheck tick, and once more
 * right before it sends DELIVERED, so it never disagrees with track_order after a cancel. One gap is accepted:
 * a cancel that commits in the milliseconds between that read and the send. Cancel is refused once the
 * delivery time has passed, so the cancel would have to land just before it. Reads per
 * stream are at most streamMs / recheckMs + 1 (10 + 1 by default), each one indexed. It closes
 * before the function time limit; EventSource reconnects.
 */
export const GET = authed<{ params: Promise<{ id: string }> }>(async ({ userId }, request, ctx) => {
  const { id } = await ctx.params;
  const { recheckMs, streamMs } = getConfig().tracking;
  let order = await findOrder(userId, id); // 404 before the stream opens if the order is not this user's
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      controller.enqueue(encoder.encode(`retry: ${recheckMs}\n\n`));
      const until = Date.now() + streamMs;
      let last = "";
      let checkedAt = Date.now();
      let finalRead = false;
      try {
        while (!request.signal.aborted && Date.now() < until) {
          let now = new Date();
          let view = orderView(order, now);
          if (view.status === "DELIVERED" && !finalRead) {
            finalRead = true; // one last read: a cancel made since the last tick must win
            order = await findOrder(userId, id);
            checkedAt = Date.now();
            now = new Date();
            view = orderView(order, now);
          }
          const key = `${view.status}:${view.eta_remaining_minutes}`;
          if (key !== last) {
            send("status", view);
            last = key;
          }
          if (view.status === "DELIVERED" || view.status === "CANCELLED") {
            send("end", { status: view.status });
            break;
          }
          // +25 ms lands just past the boundary, so the next view has changed.
          await sleep(Math.min(msUntilNextChange(order.schedule, now) + 25, recheckMs, until - Date.now()), request.signal);
          if (Date.now() - checkedAt >= recheckMs) {
            order = await findOrder(userId, id);
            checkedAt = Date.now();
          }
        }
      } catch (error) {
        // Internal errors stay in the server log; the browser's EventSource reconnects after `retry`.
        if (!request.signal.aborted) {
          console.error("order tracking failed", error);
          send("error", { message: "Live tracking failed; reconnecting." });
        }
      }
      try {
        controller.close();
      } catch {
        // Already closed because the client went away.
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
});
