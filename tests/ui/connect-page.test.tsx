// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => {
  const router = { replace: () => undefined };
  return { usePathname: () => "/connect", useRouter: () => router };
});
vi.mock("@/components/api", () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock("@/components/use-me", () => ({ useMe: () => ({ me: undefined }) }));

import ConnectPage from "@/app/connect/page";

const page = () => render(<ConnectPage />).container;

describe("connect page", () => {
  it("tells the reader to create a token first and that the placeholder must be replaced", () => {
    const text = page().textContent!;
    expect(text).toContain("Create a token first, then these snippets fill in");
    expect(text).toContain("twg_YOUR_TOKEN");
    expect(text).toContain("shown only once");
  });

  it("explains the label and the Node.js need, and says tokens are loading", () => {
    const text = page().textContent!;
    expect(text).toContain("Only a name for you");
    expect(text).toContain("needs Node.js");
    expect(text).toContain("Loading tokens");
  });

  it("offers a usable copy button for every snippet and the -y flag for npx", () => {
    const root = page();
    const copies = screen.getAllByRole("button", { name: /^Copy / });
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies) expect((copy as HTMLButtonElement).disabled).toBe(false);
    expect(root.textContent).toContain("npx -y @modelcontextprotocol/inspector");
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
  });
});
