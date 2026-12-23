import type { UIMessage } from "ai";

import type { CartView } from "@/core/schemas";

import { toolView } from "./parts";

/**
 * Index of the message that holds the newest order summary still waiting for a yes, or -1.
 * An order placed after a summary answers it, so that summary is no longer waiting. O(parts).
 */
export function pendingPreviewIndex(messages: readonly UIMessage[]): number {
  let pending = -1;
  messages.forEach((m, i) => {
    for (const view of m.parts.map(toolView)) {
      if (view?.state !== "output-available" || view.result?.isError) continue;
      if (view.name === "preview_order") pending = i;
      else if (view.name === "place_order") pending = -1;
    }
  });
  return pending;
}

/** A summary is out of date only when the cart changed after it and it is the one still waiting for a yes. */
export const isStale = (index: number, editedAt: number, pending: number): boolean => index < editedAt && index === pending;

const NO_DISH = "What would you like to eat?";

/** The hint inside the message box: a real dish from this user's city without its size note in brackets (the rest of the name still matches), or a plain question when none is known yet. */
export const inputExample = (dishName: string | undefined): string => {
  const name = dishName?.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return name ? `e.g. ${name}` : NO_DISH;
};

const CART_COPY = {
  closed: (name: string) => `${name} is closed right now and cannot take orders. Pick a dish from an open restaurant instead.`,
  far: (name: string) => `${name} does not deliver to your address. Pick a dish from a restaurant that does.`,
  tool: / Fix this before preview_order\.$/,
};

/** The cart's notes in plain words for the web panel: no tool names, one clear next step when the restaurant cannot take the order. */
export function cartNotes(cart: CartView): string[] {
  const r = cart.restaurant;
  if (r && !r.can_order) return [r.is_open ? CART_COPY.far(r.name) : CART_COPY.closed(r.name)];
  return cart.notes.map((n) => n.replace(CART_COPY.tool, ""));
}
