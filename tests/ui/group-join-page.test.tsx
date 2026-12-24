import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CartPanelView } from "@/components/chat/cart-panel";
import { joinedLine, joinGroupOrder, joinProblem, safeNextPath } from "@/components/group-join";
import { ApiError } from "@/components/api";
import type { CartView, GroupView } from "@/core/schemas";

const CODE = `grp_${"A".repeat(43)}`;
const state = vi.hoisted(() => ({ me: undefined as unknown, post: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ code: `grp_${"A".repeat(43)}` }), useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/chat" }));
vi.mock("@/components/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/api")>()), api: state.post }));
vi.mock("@/components/use-me", () => ({ useMe: () => ({ me: state.me, failed: false, reload: () => undefined }) }));

import { JoinGroup } from "@/app/group/[code]/join";

beforeEach(() => {
  state.post.mockReset();
  state.me = { account: { id: "u1", email: "a@example.com", name: "Asha", isEval: false }, profile: {} };
});

describe("the join page", () => {
  it("makes no request when it opens, and asks the signed-in user to click Join", () => {
    const html = renderToStaticMarkup(<JoinGroup />);
    expect(state.post).not.toHaveBeenCalled();
    expect(html).toContain(">Join<");
    expect(html).toContain("Only the host places the order");
    expect(html).toContain('href="/profile"');
  });

  it("shows a signed-out visitor the login and sign-up links that bring them back, and nothing else to click", () => {
    state.me = null;
    const html = renderToStaticMarkup(<JoinGroup />);
    expect(state.post).not.toHaveBeenCalled();
    expect(html).toContain(`/login?next=${encodeURIComponent(`/group/${CODE}`)}`);
    expect(html).toContain(`/signup?next=${encodeURIComponent(`/group/${CODE}`)}`);
    expect(html).not.toContain(">Join<");
  });

  it("uses 16px text and 44px targets", () => {
    // Only this page's own card: the shared sign-in shell around it is not this page's text.
    const card = renderToStaticMarkup(<JoinGroup />).split("<h1")[1]!;
    expect(card.slice(card.indexOf("<button"))).not.toMatch(/text-(sm|xs)\b|text-\[\d+px\]/);
    expect(card).toContain("min-h-11");
  });
});

describe("joining", () => {
  const group = { members: [{ name: "Hema", role: "host" }, { name: "Asha", role: "member" }] } as GroupView;

  it("posts the code in the body only when called, then replaces the page with the chat", async () => {
    const post = vi.fn().mockResolvedValue({ group });
    const leave = vi.fn();
    const joined = vi.fn();
    expect(post).not.toHaveBeenCalled();
    expect(await joinGroupOrder(CODE, { post, leave }, joined)).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/groups/join", { code: CODE });
    expect(joined).toHaveBeenCalledWith(group);
    expect(leave).toHaveBeenCalledWith("/chat");
    expect(joinedLine(group)).toBe("You joined Hema's group order with 2 people.");
  });

  it("says plainly why it failed, and stays on the page", async () => {
    const leave = vi.fn();
    for (const [code, text] of [
      ["GROUP_NOT_FOUND", "This link is no longer valid"],
      ["GROUP_FULL", "This group order is full"],
      ["ALREADY_IN_GROUP", "already in a group order"],
    ] as const) {
      const post = vi.fn().mockRejectedValue(new ApiError("server words", code, 409));
      expect(await joinGroupOrder(CODE, { post, leave }, vi.fn())).toContain(text);
    }
    expect(leave).not.toHaveBeenCalled();
    expect(joinProblem(new TypeError("fetch failed"))).toContain("Check your connection");
  });
});

describe("the page to return to after signing in", () => {
  it("accepts a path on this site and nothing else", () => {
    expect(safeNextPath(`/group/${CODE}`)).toBe(`/group/${CODE}`);
    for (const bad of [null, undefined, "", "//evil.example", "/\\evil.example", "https://evil.example/group/x", "javascript:alert(1)", "/a b", "/a\nb", `/${"a".repeat(400)}`]) {
      expect(safeNextPath(bad), String(bad)).toBeUndefined();
    }
  });
});

describe("the cart panel in a group order", () => {
  const line = { dish_id: "D1", name: "Masala Dosa", qty: 3, price_inr: 120, line_total_inr: 360, veg_type: "veg", spice_level: 2, allergens: [], prep_minutes: 15 };
  const group = (role: "host" | "member"): GroupView => ({
    group_id: "grp_1",
    role,
    expires_at: "2030-01-01T00:00:00.000Z",
    max_members: 6,
    link_active: true,
    members: [
      { name: "Hema", role: "host", item_count: 1, is_you: role === "host" },
      { name: "Asha", role: "member", item_count: 2, is_you: role === "member" },
    ],
    items: [],
  });
  const cart = (role: "host" | "member"): CartView =>
    ({
      restaurant: { restaurant_id: "R1", name: "Dosa Hub", is_open: true, can_order: true },
      items: [{ ...line, added_by: [{ name: "Hema", qty: 1 }, { name: "Asha", qty: 2 }] }, { ...line, dish_id: "D2", name: "Idli", added_by: [{ name: "Hema", qty: 3 }] }],
      item_count: 6,
      total_inr: 720,
      within_budget: true,
      high_value: false,
      reconfirmation_needed_for: [],
      constraints: {},
      version: 2,
      notes: [],
      group: group(role),
    }) as unknown as CartView;
  const noop = () => undefined;
  const panel = (role: "host" | "member") => renderToStaticMarkup(<CartPanelView cart={cart(role)} onChange={noop} onClear={noop} onRefresh={noop} onShare={noop} onLeave={noop} />);

  it("shows the badge, the people and who added each dish", () => {
    const html = panel("host");
    expect(html).toContain("Group order");
    expect(html).toContain("Hema (host) (you), Asha");
    expect(html).toContain("2 of 6 people");
    expect(html).toContain("added by Hema ×1, Asha ×2");
  });

  it("offers Copy link and Close group to the host only; a friend can only leave", () => {
    const host = panel("host");
    expect(host).toContain("Copy link");
    expect(host).toContain("Close group");
    expect(host).not.toContain("Leave group");
    const friend = panel("member");
    expect(friend).not.toContain("Copy link");
    expect(friend).toContain("Leave group");
    expect(friend).toContain("Only the host can place this order.");
  });

  it("lets a person change only the dishes they added", () => {
    const html = panel("member");
    expect(html).toMatch(/aria-label="One more Masala Dosa"/);
    const disabledFor = (name: string) => new RegExp(`<button[^>]*disabled=""[^>]*aria-label="One more ${name}"`).test(html);
    expect(disabledFor("Idli")).toBe(true);
    expect(disabledFor("Masala Dosa")).toBe(false);
  });

  it("keeps a plain cart exactly as it was", () => {
    const { group: _group, items, ...rest } = cart("host");
    void _group;
    const plain = { ...rest, items: items.map(({ added_by: _by, ...l }) => (void _by, l)) };
    const html = renderToStaticMarkup(<CartPanelView cart={plain as CartView} onChange={noop} onClear={noop} onRefresh={noop} />);
    expect(html).toContain("Your cart");
    expect(html).not.toContain("Group order");
    expect(html).not.toContain("added by");
  });
});
