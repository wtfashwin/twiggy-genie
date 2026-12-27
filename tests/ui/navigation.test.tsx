import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => ({ path: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useRouter: () => ({ replace: nav.replace }) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn(async () => undefined) }));

import { api } from "@/components/api";
import { Nav } from "@/components/nav";

import { by, mount } from "./support/mini-dom";
import { routeExists } from "./support/routes";

beforeEach(() => {
  vi.mocked(api).mockClear();
  nav.replace.mockClear();
  nav.path = "";
});

const menu = (app: ReturnType<typeof mount>) => app.get(by.type("nav"));

describe("top navigation", () => {
  it("links only to pages that exist", () => {
    const app = mount(<Nav />);
    const links = app.all(by.type("a"));
    expect(links.length).toBeGreaterThan(1);
    for (const l of links) expect(routeExists(String(l.props.href))).toBe(true);
  });

  it("marks only the link for the current page", () => {
    const first = mount(<Nav />);
    const hrefs = first.all((n) => n.type === "a" && menu(first).children.includes(n)).map((l) => String(l.props.href));
    const target = hrefs[hrefs.length - 1]!;
    nav.path = target;
    const app = mount(<Nav />);
    const classes = new Map(app.all((n) => n.type === "a" && menu(app).children.includes(n)).map((l) => [String(l.props.href), String(l.props.className)]));
    const current = classes.get(target)!;
    for (const [href, cls] of classes) if (href !== target) expect(cls).not.toBe(current);
    expect(classes.size).toBe(hrefs.length);
  });

  it("shows the person's name when there is one, and nothing when there is not", () => {
    const name = "Asha Rao";
    expect(mount(<Nav name={name} />).text()).toContain(name);
    expect(mount(<Nav name={null} />).text()).not.toContain(name);
    expect(mount(<Nav />).all(by.type("span")).filter((s) => s.props.className?.includes("hidden")).length).toBe(0);
  });

  it("log out ends the session on the server, then goes to the login page", async () => {
    const app = mount(<Nav />);
    await app.fire(app.get(by.role("button")), "onClick");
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
    const app = mount(<Nav />);
    await expect(app.fire(app.get(by.role("button")), "onClick")).rejects.toThrow("offline");
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
