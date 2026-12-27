import { CITIES } from "@/core/constants";
import { LIFECYCLE } from "@/core/simulator";
import { GroupViewSchema, OrderViewSchema, ProfileViewSchema, type GroupView, type OrderView, type ProfileView } from "@/core/schemas";
import type { Me } from "@/components/use-me";

const at = "2026-01-02T03:04:05.000Z";

/** Built by hand, then run through the app's own schema, so a fixture can never drift from the real shape. */
export function order(patch: Partial<OrderView> = {}): OrderView {
  return OrderViewSchema.parse({
    order_id: "ord_a1",
    status: LIFECYCLE[0],
    timeline: [{ status: LIFECYCLE[0], at }],
    eta_minutes: 30,
    eta_remaining_minutes: 25,
    minutes_are_simulated: true,
    seconds_per_minute: 2,
    can_cancel: true,
    refund_if_cancelled_now_inr: 100,
    restaurant: { restaurant_id: "r1", name: "Dosa Camp" },
    items: [{ dish_id: "d1", name: "Masala dosa", qty: 2, price_inr: 90, line_total_inr: 180, veg_type: "veg", spice_level: 1, allergens: [], prep_minutes: 10 }],
    total_inr: 180,
    deliver_to: { label: "Home", city: CITIES[0] },
    placed_at: at,
    ...patch,
  });
}

export function profile(patch: Partial<ProfileView> = {}): ProfileView {
  return ProfileViewSchema.parse({
    food_set: true,
    diet: "veg",
    allergens: ["peanut"],
    untracked_allergens: ["mushroom"],
    budget_inr: 400,
    city: CITIES[1],
    deliver_to: { label: "Koramangala", city: CITIES[1], address_line: "Flat 4", is_default: false, pod: { cell: "c1", restaurants_in_reach: 7, nearest_restaurant: { name: "Dosa Camp", distance_km: 1.4 }, fastest_eta_min: 22 } },
    usuals: [],
    recent_orders: [],
    ...patch,
  });
}

export function me(patch: Partial<Me["account"]> = {}, prof: ProfileView = profile()): Me {
  return { account: { id: "u1", email: "asha@example.com", name: "Asha", isEval: false, ...patch }, profile: prof };
}

export function group(patch: Partial<GroupView> = {}): GroupView {
  return GroupViewSchema.parse({
    group_id: "g1",
    role: "member",
    expires_at: at,
    max_members: 4,
    link_active: true,
    members: [
      { name: "Hema", role: "host", item_count: 1, is_you: false },
      { name: "Asha", role: "member", item_count: 0, is_you: true },
    ],
    items: [],
    ...patch,
  });
}
