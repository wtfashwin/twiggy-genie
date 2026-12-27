import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CartPanel } from "@/components/chat/cart-panel";
import { inr } from "@/components/ui";
import type { CartView } from "@/core/schemas";
import { clickOn, flush, setVisibility, getByRole, queryAllByRole, queryByRole, render, textOfNode, type FakeElement } from "./support/browser";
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
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  current = cartOf();
  server = installServer({ "GET /api/cart": () => json(current) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setVisibility("visible");
});

const mount = (props: { refreshKey?: string; onEdited?: () => void } = {}) => render(<CartPanel refreshKey={props.refreshKey ?? "k1"} onEdited={props.onEdited} />);
const gets = () => server.callsTo("GET /api/cart").length;
const button = (screen: { container: FakeElement }, name: string | RegExp) => getByRole(screen.container, "button", name);
const advance = (ms: number) => flush(() => vi.advanceTimersByTimeAsync(ms));

describe("cart panel loading and polling", () => {
  it("says it is loading, then shows the cart the server returned", async () => {
    let answer!: (r: Response) => void;
    server.route("GET /api/cart", () => new Promise<Response>((r) => (answer = r)));
    const screen = await mount();
    expect(getByRole(screen.container, "status").textContent).toBeTruthy();
    await flush(() => answer(json(current)));
    const text = textOfNode(screen.container);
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
    const screen = await mount();
    server.route("GET /api/cart", () => json({ error: { message: "down" } }, 500));
    const before = gets();
    await advance(60_000);
    expect(gets()).toBeGreaterThan(before);
    expect(textOfNode(screen.container)).toContain(current.items[0]!.name);
    expect(queryByRole(screen.container, "alert")).toBeNull();
  });

  it("stops polling when it is removed, and reloads when the refresh key or Refresh says so", async () => {
    const screen = await mount();
    const first = gets();
    await flush(() => screen.root.render(<CartPanel refreshKey="k2" />));
    expect(gets()).toBe(first + 1);
    await clickOn(button(screen, "Refresh"));
    expect(gets()).toBe(first + 2);
    await screen.unmount();
    const after = gets();
    await advance(60_000);
    expect(gets()).toBe(after);
  });
});

describe("cart panel removed mid-request", () => {
  it("a read that lands after the panel is gone does not start another poll", async () => {
    let answer!: (r: Response) => void;
    server.route("GET /api/cart", () => new Promise<Response>((r) => (answer = r)));
    const screen = await mount();
    await screen.unmount();
    await flush(() => answer(json(current)));
    const settled = gets();
    await advance(60_000);
    expect(gets()).toBe(settled);
  });

  it("a cart with an ETA but no restaurant still shows the ETA", async () => {
    current = cartOf({ restaurant: undefined });
    const screen = await mount();
    expect(textOfNode(screen.container)).toContain(String(current.eta!.total_minutes));
  });
});

describe("changing the cart", () => {
  it("one more and one less send the new quantity, show the returned cart, tell the parent and reload", async () => {
    const onEdited = vi.fn();
    const screen = await mount({ onEdited });
    const item = current.items[0]!;
    server.route(`PATCH /api/cart/items/${item.dish_id}`, ({ body }) => {
      current = cartOf({ items: [line(item.dish_id, item.name, (body as { quantity: number }).quantity)], total_inr: 999 });
      return json(current);
    });
    const before = gets();
    await clickOn(button(screen, `One more ${item.name}`));
    expect(server.callsTo(`PATCH /api/cart/items/${item.dish_id}`)).toEqual([{ quantity: item.qty + 1 }]);
    expect(onEdited).toHaveBeenCalledTimes(1);
    expect(textOfNode(screen.container)).toContain(inr(999));
    expect(gets()).toBe(before + 1);
    await clickOn(button(screen, `One less ${item.name}`));
    expect(server.callsTo(`PATCH /api/cart/items/${item.dish_id}`).at(-1)).toEqual({ quantity: item.qty });
  });

  it("works without an onEdited callback", async () => {
    const screen = await mount();
    server.route("DELETE /api/cart", () => json((current = cartOf({ items: [], total_inr: 0 }))));
    await clickOn(button(screen, "Clear"));
    expect(server.callsTo("DELETE /api/cart")).toHaveLength(1);
    expect(queryByRole(screen.container, "button", "Clear")).toBeNull();
  });

  it("a failed change keeps the cart and shows the reason; the next success clears it", async () => {
    const screen = await mount();
    const reason = "Dish is out of stock";
    server.route("PATCH /api/cart/items/d1", () => json({ error: { message: reason } }, 409));
    await clickOn(button(screen, /One more/));
    expect(getByRole(screen.container, "alert").textContent).toBe(reason);
    expect(textOfNode(screen.container)).toContain(current.items[0]!.name);
    server.route("PATCH /api/cart/items/d1", () => json(current));
    await clickOn(button(screen, /One more/));
    expect(queryByRole(screen.container, "alert")).toBeNull();
  });

  it("a request that fails without an Error still gives a readable message", async () => {
    const screen = await mount();
    failFetchWhen((_url, init) => init?.method === "DELETE", "offline");
    await clickOn(button(screen, "Clear"));
    const text = getByRole(screen.container, "alert").textContent!;
    expect(text).toBeTruthy();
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
    const screen = await mount();
    const text = textOfNode(screen.container);
    for (const fact of [inr(150), inr(500), "45"]) expect(text).toContain(fact);
    expect(text).not.toContain(`~${current.eta!.total_minutes} min`);
  });

  it("a cart within budget is said so, and a closed restaurant reads differently from one that does not deliver", async () => {
    current = cartOf({ budget_inr: 400, within_budget: true });
    const within = textOfNode((await mount()).container);
    current = cartOf({ budget_inr: 400, within_budget: false });
    const over = textOfNode((await mount()).container);
    expect(within).not.toBe(over);
    current = cartOf({ restaurant: { restaurant_id: "r1", name: "Spice Hut", is_open: false, can_order: false } });
    const closed = textOfNode((await mount()).container);
    current = cartOf({ restaurant: { restaurant_id: "r1", name: "Spice Hut", is_open: true, can_order: false } });
    const far = textOfNode((await mount()).container);
    expect(closed).not.toBe(far);
  });

  it("an empty cart says so and offers no Clear", async () => {
    current = cartOf({ items: [], total_inr: 0 });
    const screen = await mount();
    expect(queryByRole(screen.container, "button", "Clear")).toBeNull();
    expect(queryAllByRole(screen.container, "button", /One more/)).toHaveLength(0);
  });

  it("a cart with no restaurant or ETA still renders its lines", async () => {
    current = cartOf({ restaurant: undefined, eta: undefined });
    const screen = await mount();
    expect(textOfNode(screen.container)).toContain(current.items[0]!.name);
    expect(textOfNode(screen.container)).not.toContain("ETA");
  });
});

describe("group cart", () => {
  const withGroup = (role: "host" | "friend") => {
    const mine = role === "host" ? "Asha" : "Ravi";
    current = cartOf({
      group: group(role),
      items: [line("d1", "Dosa", 1, { added_by: [{ name: "Asha", qty: 1 }] }), line("d2", "Idli", 2, { added_by: [{ name: "Ravi", qty: 2 }] }), line("d3", "Vada", 1)],
    });
    return mine;
  };

  it("a person can change only the dishes they added", async () => {
    withGroup("friend");
    const screen = await mount();
    const enabled = (name: string) => !getByRole(screen.container, "button", `One more ${name}`).isDisabled;
    expect(enabled("Idli")).toBe(true);
    expect(enabled("Dosa")).toBe(false);
    expect(enabled("Vada")).toBe(false);
    expect(textOfNode(screen.container)).toContain("Asha");
  });

  it("the host copies a new link to the clipboard and is told so; a friend cannot", async () => {
    withGroup("host");
    const url = "https://app.test/join/abc";
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    server.route("POST /api/groups/share", () => json({ share_url: url }));
    const screen = await mount();
    const copy = button(screen, /link/i);
    const noticeBefore = textOfNode(screen.container);
    await clickOn(copy);
    expect(writeText).toHaveBeenCalledWith(url);
    expect(textOfNode(screen.container).length).toBeGreaterThan(noticeBefore.length);
    expect(queryAllByRole(screen.container, "button", /link/i)).toHaveLength(1);
  });

  it("a failed share shows the reason", async () => {
    withGroup("host");
    server.route("POST /api/groups/share", () => json({ error: { message: "Link failed" } }, 500));
    const screen = await mount();
    await clickOn(button(screen, /link/i));
    expect(getByRole(screen.container, "alert").textContent).toBe("Link failed");
  });

  it("a share that fails without an Error gives a readable message", async () => {
    withGroup("host");
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject("denied") } });
    server.route("POST /api/groups/share", () => json({ share_url: "u" }));
    const screen = await mount();
    await clickOn(button(screen, /link/i));
    const text = getByRole(screen.container, "alert").textContent!;
    expect(text).toBeTruthy();
    expect(text).not.toBe("denied");
  });

  // Buttons in page order: Clear, then the group controls (host: copy link, close; friend: leave), then each dish's less and more, then Refresh.
  const leaveButton = (screen: { container: FakeElement }, role: "host" | "friend") => queryAllByRole(screen.container, "button")[role === "host" ? 2 : 1]!;

  it("leaving the group calls the server, tells the parent and reloads; the host's button reads differently from a friend's", async () => {
    const onEdited = vi.fn();
    withGroup("host");
    server.route("POST /api/groups/leave", () => json({}));
    const hostScreen = await mount({ onEdited });
    const hostLabel = leaveButton(hostScreen, "host").textContent;
    const before = gets();
    await clickOn(leaveButton(hostScreen, "host"));
    expect(server.callsTo("POST /api/groups/leave")).toHaveLength(1);
    expect(onEdited).toHaveBeenCalledTimes(1);
    expect(gets()).toBe(before + 1);
    withGroup("friend");
    const friend = await mount();
    expect(leaveButton(friend, "friend").textContent).not.toBe(hostLabel);
  });

  it("a failed leave shows the reason, and a non-Error failure a readable one", async () => {
    withGroup("friend");
    server.route("POST /api/groups/leave", () => json({ error: { message: "Cannot leave now" } }, 409));
    const screen = await mount();
    await clickOn(leaveButton(screen, "friend"));
    expect(getByRole(screen.container, "alert").textContent).toBe("Cannot leave now");
    failFetchWhen((url) => url.includes("leave"), "offline");
    await clickOn(leaveButton(screen, "friend"));
    expect(getByRole(screen.container, "alert").textContent).not.toBe("offline");
  });
});
