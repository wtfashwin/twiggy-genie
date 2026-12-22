import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Nav } from "@/components/nav";
import { ErrorNote } from "@/components/ui";

vi.mock("next/navigation", () => ({ usePathname: () => "/profile", useRouter: () => ({ replace: () => undefined }) }));

describe("shared parts meet the UI standard", () => {
  it("error text is 16px, not 14px", () => {
    const h = renderToStaticMarkup(<ErrorNote>Nope</ErrorNote>);
    expect(h).toContain("text-base");
    expect(h).not.toContain("text-sm");
  });
  it("the header wraps instead of scrolling sideways and every link is a 44px target at 16px", () => {
    const h = renderToStaticMarkup(<Nav name="Asha" />);
    expect(h).toContain("flex-wrap");
    expect(h).not.toContain("text-sm");
    expect(h).toContain("min-h-11");
  });
});
