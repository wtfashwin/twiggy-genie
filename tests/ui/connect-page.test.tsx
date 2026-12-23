import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: slots in call order, effects never run.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = init;
    return [hooks.slots[k] as T, (v: T) => void (hooks.slots[k] = v)];
  },
  useEffect: () => undefined,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/connect", useRouter: () => ({ replace: () => undefined }) }));
vi.mock("@/components/api", () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock("@/components/use-me", () => ({ useMe: () => ({ me: undefined }) }));

import ConnectPage from "@/app/connect/page";

const render = () => {
  hooks.at = 0;
  return renderToStaticMarkup(<ConnectPage />);
};
beforeEach(() => {
  hooks.slots = [];
});

describe("connect page", () => {
  it("tells the reader to create a token first and that the placeholder must be replaced", () => {
    const html = render();
    expect(html).toContain("Create a token first, then these snippets fill in");
    expect(html).toContain("twg_YOUR_TOKEN");
    expect(html).toContain("shown only once");
  });

  it("explains the label and the Node.js need, and says tokens are loading", () => {
    const html = render();
    expect(html).toContain("Only a name for you");
    expect(html).toContain("needs Node.js");
    expect(html).toContain("Loading tokens");
  });

  it("uses 16px text, 44px copy buttons and the -y flag for npx", () => {
    const html = render();
    expect(html).not.toMatch(/text-(sm|xs)|text-\[\d+px\]/);
    expect(html).toContain("min-h-11");
    expect(html).toContain("npx -y @modelcontextprotocol/inspector");
    expect(html).toContain('role="status"');
  });
});
