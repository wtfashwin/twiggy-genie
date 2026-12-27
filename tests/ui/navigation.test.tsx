// @vitest-environment happy-dom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "", replace: vi.fn() }));
vi.mock("next/navigation", () => {
  const router = { replace: nav.replace };
  return { usePathname: () => nav.path, useRouter: () => router };
});
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn(async () => undefined) }));

import { api } from "@/components/api";
import { Nav } from "@/components/nav";

import { routeExists } from "./support/routes";

beforeEach(() => {
  vi.mocked(api).mockClear();
  nav.replace.mockClear();
  nav.path = "";
});

const menu = () => screen.getByRole("navigation");
const menuLinks = () => within(menu()).getAllByRole("link");
const logOut = () => screen.getByRole("button");

describe("top navigation", () => {
  it("links only to pages that exist", () => {
    render(<Nav />);
    const links = screen.getAllByRole("link");
    expect(links.length).toBeGreaterThan(1);
    for (const l of links) expect(routeExists(l.getAttribute("href")!)).toBe(true);
  });

  it("marks only the link for the current page", () => {
    const first = render(<Nav />);
    const hrefs = menuLinks().map((l) => l.getAttribute("href")!);
    const target = hrefs[hrefs.length - 1]!;
    first.unmount();
    nav.path = target;
    render(<Nav />);
    const classes = new Map(menuLinks().map((l) => [l.getAttribute("href")!, l.className]));
    const current = classes.get(target)!;
    for (const [href, cls] of classes) if (href !== target) expect(cls).not.toBe(current);
    expect(classes.size).toBe(hrefs.length);
  });

  it("shows the person's name when there is one, and nothing when there is not", () => {
    const name = "Asha Rao";
    const named = render(<Nav name={name} />);
    expect(document.body.textContent).toContain(name);
    named.unmount();
    const none = render(<Nav name={null} />);
    expect(document.body.textContent).not.toContain(name);
    none.unmount();
    render(<Nav />);
    expect(Array.from(document.querySelectorAll("span")).filter((s) => s.className.includes("hidden")).length).toBe(0);
  });

  it("log out ends the session on the server, then goes to the login page", async () => {
    render(<Nav />);
    await userEvent.setup().click(logOut());
    expect(api).toHaveBeenCalledTimes(1);
    const [path, init] = vi.mocked(api).mock.calls[0]!;
    expect(String(path)).toMatch(/^\/api\/auth\/logout/);
    expect(init).toMatchObject({ method: "POST" });
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
    expect(vi.mocked(api).mock.invocationCallOrder[0]).toBeLessThan(nav.replace.mock.invocationCallOrder[0]!);
  });

  it("stays on the page when the server cannot end the session", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("offline"));
    render(<Nav />);
    // The click handler rethrows the failure; the page must not move on.
    const unhandled = new Promise<unknown>((resolve) => process.once("unhandledRejection", resolve));
    await userEvent.setup().click(logOut());
    await expect(unhandled).resolves.toMatchObject({ message: "offline" });
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
