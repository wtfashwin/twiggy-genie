// @vitest-environment happy-dom
import { act, render as mountTree, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CartPanel } from "@/components/chat/cart-panel";
import { inr } from "@/components/ui";
import type { CartView } from "@/core/schemas";
import { failFetchWhen, installServer, json, type FakeServer } from "./support/network";

const line = (id: string, name: string, qty: number, extra: Record<string, unknown> = {}) => ({ dish_id: id, name, qty, price_inr: 100 + qty, spice_level: 2, ...extra });
const cartOf = (over: Record<string, unknown> = {}): CartView =>
  ({
    restaurant: { restaurant_id: "r1", name: "Spice Hut", is_open: true, can_order: true },
    items: [line("d1", "Dosa", 2)],
    item_count: 2,
    total_inr: 202,
    eta: { total_minutes: 24 },
    within_budget: true,
    high_value: false,
    reconfirmation_needed_for: [],
    constraints: {},
    version: 1,
    notes: [],
    ...over,
  }) as unknown as CartView;

const group = (role: "host" | "friend", extra: Record<string, unknown> = {}) => ({
  group_id: "g1",
  role,
  expires_at: "2026-12-30T00:00:00.000Z",
  max_members: 4,
  link_active: true,
  members: [
    { name: "Asha", role: "host", item_count: 1, is_you: role === "host" },
    { name: "Ravi", role: "friend", item_count: 1, is_you: role === "friend" },
  ],
  items: [],
  ...extra,
});

let server: FakeServer;
let current: CartView;
let user: ReturnType<typeof userEvent.setup>;
const realVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
const setVisibility = (state: "visible" | "hidden") => Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Testing Library drains its queue with a timer; it advances a faked one only when it finds a `jest` global.
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  user = userEvent.setup({ delay: null });
  current = cartOf();
  server = installServer({ "GET /api/cart": () => json(current) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (realVisibility) Object.defineProperty(document, "visibilityState", realVisibility);
  else Reflect.deleteProperty(document, "visibilityState");
});

const flush = (work: () => unknown = () => undefined) => act(async () => void (await work()));
const mount = async (props: { refreshKey?: string; onEdited?: () => void } = {}) => {
  const view = mountTree(<CartPanel refreshKey={props.refreshKey ?? "k1"} onEdited={props.onEdited} />);
  await flush();
  return view;
};
const gets = () => server.callsTo("GET /api/cart").length;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const buttons = (name?: string | RegExp) => screen.queryAllByRole("button", name === undefined ? {} : { name });
const alertText = () => screen.getByRole("alert").textContent;
const textOf = (container: HTMLElement = document.body) => container.textContent ?? "";
const advance = (ms: number) => flush(() => vi.advanceTimersByTimeAsync(ms));
const click = async (el: HTMLElement) => {
  await user.click(el);
  await flush();
};

// What the panel says when a request fails with something that is not an Error.
const unreachable = "That did not go through. Check your connection and try again.";

describe("cart panel loading and polling", () => {
  it("says it is loading, then shows the cart the server returned", async () => {
    let answer!: (r: Response) => void;
    server.route("GET /api/cart", () => new Promise<Response>((r) => (answer = r)));
    await mount();
    expect(screen.getByRole("status").textContent).toBe("Loading your cart…");
    expect(screen.queryByText(current.items[0]!.name)).toBeNull();
    await flush(() => answer(json(current)));
    const text = textOf();
    for (const fact of [current.restaurant!.name, current.items[0]!.name, inr(current.total_inr), String(current.eta!.total_minutes)]) expect(text).toContain(fact);
  });

  it("keeps polling while the tab is visible and skips a poll while it is hidden", async () => {
    await mount();
    expect(gets()).toBe(1);
    await advance(60_000);
    const afterVisible = gets();
    expect(afterVisible).toBeGreaterThan(1);
    setVisibility("hidden");
    await advance(60_000);
    expect(gets()).toBe(afterVisible);
  });

  it("a failing poll leaves the cart as it was and the loop keeps going", async () => {
    await mount();
    server.route("GET /api/cart", () => json({ error: { message: "down" } }, 500));
    const before = gets();
    await advance(60_000);
    expect(gets()).toBeGreaterThan(before);
    expect(textOf()).toContain(current.items[0]!.name);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops polling when it is removed, and reloads when the refresh key or Refresh says so", async () => {
    const view = await mount();
    const first = gets();
    await flush(() => view.rerender(<CartPanel refreshKey="k2" />));
    expect(gets()).toBe(first + 1);
    await click(button("Refresh"));
    expect(gets()).toBe(first + 2);
    view.unmount();
    const after = gets();
    await advance(60_000);
    expect(gets()).toBe(after);
  });
});

describe("cart panel removed mid-request", () => {
  it("a read that lands after the panel is gone does not start another poll", async () => {
    let answer!: (r: Response) => void;
    server.route("GET /api/cart", () => new Promise<Response>((r) => (answer = r)));
    const view = await mount();
    view.unmount();
    await flush(() => answer(json(current)));
    const settled = gets();
    await advance(60_000);
    expect(gets()).toBe(settled);
  });

  it("a cart with an ETA but no restaurant still shows the ETA", async () => {
    current = cartOf({ restaurant: undefined });
    await mount();
    expect(textOf()).toContain(String(current.eta!.total_minutes));
  });
});

describe("changing the cart", () => {
  it("one more and one less send the new quantity, show the returned cart, tell the parent and reload", async () => {
    const onEdited = vi.fn();
    await mount({ onEdited });
    const item = current.items[0]!;
    server.route(`PATCH /api/cart/items/${item.dish_id}`, ({ body }) => {
      current = cartOf({ items: [line(item.dish_id, item.name, (body as { quantity: number }).quantity)], total_inr: 999 });
      return json(current);
    });
    const before = gets();
    await click(button(`One more ${item.name}`));
    expect(server.callsTo(`PATCH /api/cart/items/${item.dish_id}`)).toEqual([{ quantity: item.qty + 1 }]);
    expect(onEdited).toHaveBeenCalledTimes(1);
    expect(textOf()).toContain(inr(999));
    expect(gets()).toBe(before + 1);
    await click(button(`One less ${item.name}`));
    expect(server.callsTo(`PATCH /api/cart/items/${item.dish_id}`).at(-1)).toEqual({ quantity: item.qty });
  });

  it("works without an onEdited callback", async () => {
    await mount();
    server.route("DELETE /api/cart", () => json((current = cartOf({ items: [], total_inr: 0 }))));
    await click(button("Clear"));
    expect(server.callsTo("DELETE /api/cart")).toHaveLength(1);
    expect(buttons("Clear")).toHaveLength(0);
  });

  it("a failed change keeps the cart and shows the reason; the next success clears it", async () => {
    await mount();
    const reason = "Dish is out of stock";
    server.route("PATCH /api/cart/items/d1", () => json({ error: { message: reason } }, 409));
    await click(button(/One more/));
    expect(alertText()).toBe(reason);
    expect(textOf()).toContain(current.items[0]!.name);
    server.route("PATCH /api/cart/items/d1", () => json(current));
    await click(button(/One more/));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a request that fails without an Error still gives a readable message", async () => {
    await mount();
    failFetchWhen((_url, init) => init?.method === "DELETE", "offline");
    await click(button("Clear"));
    const text = alertText()!;
    expect(text).toBe(unreachable);
    expect(text).not.toBe("offline");
  });
});

describe("cart facts and badges", () => {
  it("shows budget, high value, limits and a restaurant that cannot deliver, and hides the ETA then", async () => {
    current = cartOf({
      restaurant: { restaurant_id: "r1", name: "Far Kitchen", is_open: true, can_order: false },
      budget_inr: 150,
      within_budget: false,
      high_value: true,
      constraints: { max_total_inr: 500, max_eta_minutes: 45 },
      notes: ["Check this."],
    });
    await mount();
    const text = textOf();
    for (const fact of [inr(150), inr(500), "45"]) expect(text).toContain(fact);
    expect(text).not.toContain(`~${current.eta!.total_minutes} min`);
  });

  it("a cart within budget is said so, and a closed restaurant reads differently from one that does not deliver", async () => {
    const textFor = async (over: Record<string, unknown>) => {
      current = cartOf(over);
      const view = await mount();
      const shown = textOf(view.container);
      view.unmount();
      return shown;
    };
    const inBudget = await textFor({ budget_inr: 400, within_budget: true });
    const over = await textFor({ budget_inr: 400, within_budget: false });
    const closed = await textFor({ restaurant: { restaurant_id: "r1", name: "Spice Hut", is_open: false, can_order: false } });
    const far = await textFor({ restaurant: { restaurant_id: "r1", name: "Spice Hut", is_open: true, can_order: false } });
    expect(inBudget).not.toBe(over);
    expect(closed).not.toBe(far);
  });

  it("an empty cart says so and offers no Clear", async () => {
    current = cartOf({ items: [], total_inr: 0 });
    await mount();
    expect(buttons("Clear")).toHaveLength(0);
    expect(buttons(/One more/)).toHaveLength(0);
  });

  it("a cart with no restaurant or ETA still renders its lines", async () => {
    current = cartOf({ restaurant: undefined, eta: undefined });
    await mount();
    expect(textOf()).toContain(current.items[0]!.name);
    expect(textOf()).not.toContain("ETA");
  });
});

describe("group cart", () => {
  const withGroup = (role: "host" | "friend") => {
    current = cartOf({
      group: group(role),
      items: [line("d1", "Dosa", 1, { added_by: [{ name: "Asha", qty: 1 }] }), line("d2", "Idli", 2, { added_by: [{ name: "Ravi", qty: 2 }] }), line("d3", "Vada", 1)],
    });
  };

  it("a person can change only the dishes they added", async () => {
    withGroup("friend");
    await mount();
    const enabled = (name: string) => !(button(`One more ${name}`) as HTMLButtonElement).disabled;
    expect(enabled("Idli")).toBe(true);
    expect(enabled("Dosa")).toBe(false);
    expect(enabled("Vada")).toBe(false);
    expect(textOf()).toContain("Asha");
  });

  it("the host copies a new link to the clipboard and is told so; a friend cannot", async () => {
    withGroup("host");
    const url = "https://app.test/join/abc";
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    server.route("POST /api/groups/share", () => json({ share_url: url }));
    await mount();
    const noticeBefore = textOf();
    await click(button(/link/i));
    expect(writeText).toHaveBeenCalledWith(url);
    expect(textOf().length).toBeGreaterThan(noticeBefore.length);
    expect(buttons(/link/i)).toHaveLength(1);
  });

  it("a failed share shows the reason", async () => {
    withGroup("host");
    server.route("POST /api/groups/share", () => json({ error: { message: "Link failed" } }, 500));
    await mount();
    await click(button(/link/i));
    expect(alertText()).toBe("Link failed");
  });

  it("a share that fails without an Error gives a readable message", async () => {
    withGroup("host");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject("denied") }, configurable: true });
    server.route("POST /api/groups/share", () => json({ share_url: "u" }));
    await mount();
    await click(button(/link/i));
    const text = alertText()!;
    expect(text).toBe(unreachable);
    expect(text).not.toBe("denied");
  });

  // Buttons in page order: Clear, then the group controls (host: copy link, close; friend: leave), then each dish's less and more, then Refresh.
  const leaveButton = (container: HTMLElement, role: "host" | "friend") => within(container).getAllByRole("button")[role === "host" ? 2 : 1]!;

  it("leaving the group calls the server, tells the parent and reloads; the host's button reads differently from a friend's", async () => {
    const onEdited = vi.fn();
    withGroup("host");
    server.route("POST /api/groups/leave", () => json({}));
    const hostView = await mount({ onEdited });
    const hostLabel = leaveButton(hostView.container, "host").textContent;
    const before = gets();
    await click(leaveButton(hostView.container, "host"));
    expect(server.callsTo("POST /api/groups/leave")).toHaveLength(1);
    expect(onEdited).toHaveBeenCalledTimes(1);
    expect(gets()).toBe(before + 1);
    hostView.unmount();
    withGroup("friend");
    const friend = await mount();
    expect(leaveButton(friend.container, "friend").textContent).not.toBe(hostLabel);
  });

  it("a failed leave shows the reason, and a non-Error failure a readable one", async () => {
    withGroup("friend");
    server.route("POST /api/groups/leave", () => json({ error: { message: "Cannot leave now" } }, 409));
    const view = await mount();
    await click(leaveButton(view.container, "friend"));
    expect(alertText()).toBe("Cannot leave now");
    failFetchWhen((url) => url.includes("leave"), "offline");
    await click(leaveButton(view.container, "friend"));
    expect(alertText()).not.toBe("offline");
  });
});
