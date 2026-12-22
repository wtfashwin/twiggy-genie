import type { UIMessage } from "ai";

import type { Alternatives } from "@/core/alternatives";
import { isAffirmation } from "@/server/agent/affirm";
import { MAX_CHAT_MESSAGES } from "@/server/agent/policy";

import { toolView } from "./parts";

/** A misheard "yes" must not order: an affirmation transcript waits in the input for one tap. */
export const autoSendsTranscript = (text: string, busy: boolean): boolean => !busy && !isAffirmation(text);

const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "clear_cart", "set_cart_constraints", "preview_order", "place_order", "cancel_order"]);

/** Changes whenever a cart-changing tool finishes, even inside a message that is still streaming. */
export function cartRefreshKey(messages: UIMessage[], status: string): string {
  let done = 0;
  for (const m of messages)
    for (const part of m.parts) {
      const t = toolView(part);
      if (t && CART_TOOLS.has(t.name) && t.state === "output-available") done++;
    }
  return `${messages.length}:${status}:${done}`;
}

/**
 * Message for a failed tracking stream, or undefined when EventSource will retry by itself.
 * A plain Event on a CLOSED source (401, 404, wrong content type) never reconnects.
 */
export function trackingProblem(e: Event, closed: boolean): string | undefined {
  if (e instanceof MessageEvent) return (JSON.parse(e.data as string) as { message?: string }).message ?? "Live tracking failed; reconnecting.";
  return closed ? "Live tracking unavailable." : undefined;
}

/**
 * Applies only the newest tracked promise's value; an older one that lands late, or after cancel(), is dropped.
 * Failures are ignored: the caller works without the value.
 */
export function newestOnly<T>(apply: (value: T) => void): { track: (p: Promise<T>) => void; cancel: () => void } {
  let latest = 0;
  return {
    track: (p) => {
      const id = ++latest;
      p.then((v) => id === latest && apply(v), () => undefined);
    },
    cancel: () => void latest++,
  };
}

/**
 * The chat request body. Same fields as the transport's default, but only the newest MAX_CHAT_MESSAGES:
 * the server reads no more, and long chats then stay far below the 1 MiB body cap.
 */
export function chatRequest(o: { body: object | undefined; id: string; messages: UIMessage[]; trigger: string; messageId: string | undefined }) {
  return { body: { ...o.body, id: o.id, messages: o.messages.slice(-MAX_CHAT_MESSAGES), trigger: o.trigger, messageId: o.messageId } };
}

/** The wait status the server streams as a transient part (it never enters the message history), and the swap choices under a preview. */
export type ChatMessage = UIMessage<unknown, { wait: { seconds: number }; alternatives: Alternatives }>;

/** Changes whenever the newest message gains or advances a part, so a status shown before it can tell output has resumed. */
export function outputKey(messages: UIMessage[]): string {
  const parts = messages.at(-1)?.parts ?? [];
  return `${messages.length}:${parts.map((p) => `${p.type}${"state" in p ? p.state : ""}${"text" in p ? p.text.length : ""}`).join(",")}`;
}

/**
 * The line to show: only while a turn is running, and only until the newest message changes from what it was when the wait began.
 * "submitted" counts: the AI SDK keeps it until the first part is written, so a wait before any output arrives in that state.
 */
export function waitLine(wait: { seconds: number; key: string } | undefined, key: string, status: string): string | undefined {
  if (!wait || (status !== "submitted" && status !== "streaming") || wait.key !== key) return undefined;
  return `Waiting for the free model quota, about ${wait.seconds} s`;
}

/** The useChat onData handler: remembers a wait with the output as it is when the wait arrives, not as last rendered. */
export function onWaitData(current: () => UIMessage[], set: (wait: { seconds: number; key: string }) => void) {
  return (part: { type: string; data?: unknown }) => {
    if (part.type === "data-wait") set({ seconds: (part.data as { seconds: number }).seconds, key: outputKey(current()) });
  };
}
