import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CartPanelView } from "@/components/chat/cart-panel";
import { ToolTrace } from "@/components/chat/tool-trace";
import { traceLabel, type ToolView } from "@/components/chat/parts";
import { inputExample } from "@/components/chat/page-rules";

describe("round 5 chat polish", () => {
  it("round 5: a dish name that is only a bracket note falls back to the plain question", () => {
    expect(inputExample("(Combo)")).toBe("What would you like to eat?");
    expect(inputExample("  ")).toBe("What would you like to eat?");
    expect(inputExample("Chole Bhature (Combo)")).toBe("e.g. Chole Bhature");
  });

  it("round 5: a finished preview chip says the preview is ready", () => {
    expect(traceLabel("preview_order", true)).toBe("Order preview ready");
    expect(traceLabel("preview_order", false)).toBe("Checking your order");
  });

  it("round 5: the chip toggle is at least 44px tall", () => {
    const view = { id: "c", name: "preview_order", state: "output-available", input: {}, result: { structuredContent: {} } } as unknown as ToolView;
    expect(renderToStaticMarkup(<ToolTrace view={view} />)).toMatch(/<summary class="[^"]*\bmin-h-11\b/);
  });

  it("round 5: Refresh is a bordered button", () => {
    const html = renderToStaticMarkup(<CartPanelView cart={undefined} onChange={() => 0} onClear={() => 0} onRefresh={() => 0} />);
    expect(html).toMatch(/<button class="[^"]*\bborder\b[^"]*"[^>]*>Refresh</);
  });
});
