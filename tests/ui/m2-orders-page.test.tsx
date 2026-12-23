import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/orders", useRouter: () => ({ replace: () => undefined }) }));

import OrdersPage from "@/app/orders/page";

describe("orders page (M2 U2)", () => {
  it("uses 16px text, no 14px or 12px", () => {
    const html = renderToStaticMarkup(<OrdersPage />);
    expect(html).not.toMatch(/text-(sm|xs)\b/);
  });
});
