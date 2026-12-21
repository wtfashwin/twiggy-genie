import { authed } from "@/server/guard";
import { trackOrder } from "@/server/services/orders";

export const maxDuration = 60;

const POLL_MS = 2_000;
// Close before the function time limit; EventSource reconnects on its own (retry below).
const STREAM_MS = 50_000;

/** Server-sent events with the order's status. Sends on every change, ends at DELIVERED or CANCELLED. */
export const GET = authed<{ params: Promise<{ id: string }> }>(async ({ userId }, request, ctx) => {
  const { id } = await ctx.params;
  await trackOrder(userId, id); // 404 before opening the stream if the order is not this user's
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      controller.enqueue(encoder.encode(`retry: ${POLL_MS}\n\n`));
      const until = Date.now() + STREAM_MS;
      let last = "";
      try {
        while (!request.signal.aborted && Date.now() < until) {
          const view = await trackOrder(userId, id);
          const key = `${view.status}:${view.eta_remaining_minutes}`;
          if (key !== last) {
            send("status", view);
            last = key;
          }
          if (view.status === "DELIVERED" || view.status === "CANCELLED") {
            send("end", { status: view.status });
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
      } catch (error) {
        send("error", { message: error instanceof Error ? error.message : "tracking failed" });
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
});
