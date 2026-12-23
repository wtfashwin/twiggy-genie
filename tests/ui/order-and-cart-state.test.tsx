import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CartView, OrderView } from "@/core/schemas";
import { CartPanelView } from "@/components/chat/cart-panel";
import { newerView } from "@/components/chat/order-tracker";
import { toolLabel } from "@/components/chat/parts";

const order = (status: string) => ({ order_id: "o", status }) as unknown as OrderView;

describe("order and cart state", () => {
  it("a cancelled order never goes back to an older status", () => {
    expect(newerView(order("CANCELLED"), order("PREPARING")).status).toBe("CANCELLED");
    expect(newerView(order("PREPARING"), order("CANCELLED")).status).toBe("CANCELLED");
    expect(newerView(undefined, order("PLACED")).status).toBe("PLACED");
  });

  it("cart buttons are off while a change is being saved", () => {
    const cart = { items: [{ dish_id: "d", name: "Dosa", qty: 1, price_inr: 50, spice_level: 1 }], constraints: {}, notes: [], total_inr: 50 } as unknown as CartView;
    const html = renderToStaticMarkup(<CartPanelView cart={cart} busy onChange={() => 0} onClear={() => 0} onRefresh={() => 0} />);
    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("tool chips use plain words", () => {
    expect(toolLabel("preview_order")).toBe("Checking your order");
    expect(toolLabel("unknown_tool_x")).toBe("Working on it");
  });
});
