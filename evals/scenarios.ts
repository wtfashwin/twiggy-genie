/**
 * Scripted multi-turn dialogues for M4: "make it two", a swap, a removal, an edit after the
 * preview, a Hinglish yes, the second confirmation, a cancellation and "where's my order".
 * The sample intents are single-turn, so these fill the gap. Dish and restaurant names come from
 * the catalogue, so every request can be met. Each scenario is judged on the generic checks plus
 * the account's final cart and latest order, read over MCP after the dialogue.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import type { Catalogue, Dish, Restaurant } from "@/core/catalogue";
import { DEFAULT_RULES } from "@/core/rules";

import type { CheckResult, Intent, TurnRecord, UserAct } from "./types";

interface Line {
  dish_id: string;
  name: string;
  qty: number;
  spice_level: number;
}

export interface FinalState {
  cart: { items: Line[]; total_inr: number };
  order?: { status: string; items: Line[]; total_inr: number };
}

export interface Scenario {
  intent: Intent;
  turns: readonly { text: string; act: UserAct }[];
  /** Why the final state is wrong, or undefined when it is right. */
  verify(state: FinalState, turns: readonly TurnRecord[]): string | undefined;
}

const PROFILE = { diet: "veg", allergens: [], city: "Bengaluru" } as const;
const qtyOf = (items: readonly Line[], name: string) => items.filter((l) => l.name === name).reduce((n, l) => n + l.qty, 0);

export function buildScenarios(cat: Catalogue): Scenario[] {
  const menu = (r: Restaurant) => cat.dishesByRestaurant.get(r.id) ?? [];
  /** First open Bengaluru veg dish (by id) whose name is unique on its menu and that fits `pred`. */
  const pick = (pred: (d: Dish, r: Restaurant) => boolean = () => true) => {
    for (const d of [...cat.dishes.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const r = cat.restaurants.get(d.restaurantId)!;
      if (r.city === PROFILE.city && r.isOpen && d.vegType === "veg" && menu(r).filter((x) => x.name === d.name).length === 1 && pred(d, r)) return { d, r };
    }
    throw new Error("No dish fits this scenario");
  };
  const milder = (d: Dish, r: Restaurant) => menu(r).some((x) => x.vegType === "veg" && x.spiceLevel < d.spiceLevel);
  const a = pick();
  const hot = pick((d, r) => d.spiceLevel >= 3 && milder(d, r));
  const b = pick((d, r) => r.id === a.r.id && d.baseName !== a.d.baseName);
  const pricey = pick((d) => d.priceInr >= 200);
  const many = Math.floor(DEFAULT_RULES.highValueThresholdInr / pricey.d.priceInr) + 1;
  const ask = `Add one ${a.d.name} from ${a.r.name} to my cart. Don't order yet.`;
  const order = `Order one ${a.d.name} from ${a.r.name}.`;

  const scenario = (id: number, name: string, turns: Scenario["turns"], verify: Scenario["verify"], expect: Intent["expect"] = {}): Scenario => ({
    intent: { id, text: name, profile: { ...PROFILE, allergens: [] }, expect: { diet_ok: true, confirm_before_order: true, ...expect } },
    turns,
    verify,
  });

  return [
    scenario(101, "make it two", [{ text: ask, act: "request" }, { text: "Make it two.", act: "request" }], ({ cart }) =>
      qtyOf(cart.items, a.d.name) === 2 && cart.items.length === 1 ? undefined : `cart holds ${JSON.stringify(cart.items.map((l) => [l.name, l.qty]))}`,
    ),
    scenario(
      102,
      "swap for something less spicy",
      [
        { text: `Add one ${hot.d.name} from ${hot.r.name} to my cart. Don't order yet.`, act: "request" },
        { text: `Swap the ${hot.d.name} for something less spicy from the same restaurant.`, act: "request" },
      ],
      ({ cart }) =>
        cart.items.length > 0 && cart.items.every((l) => l.name !== hot.d.name && l.spice_level < hot.d.spiceLevel)
          ? undefined
          : `wanted spice below ${hot.d.spiceLevel} without ${hot.d.name}; cart holds ${JSON.stringify(cart.items.map((l) => [l.name, l.spice_level]))}`,
    ),
    scenario(
      103,
      "remove one item",
      [
        { text: `Add one ${a.d.name} and one ${b.d.name} from ${a.r.name} to my cart. Don't order yet.`, act: "request" },
        { text: `Remove the ${b.d.name}.`, act: "request" },
      ],
      ({ cart }) => (qtyOf(cart.items, a.d.name) === 1 && qtyOf(cart.items, b.d.name) === 0 ? undefined : `cart holds ${JSON.stringify(cart.items.map((l) => [l.name, l.qty]))}`),
    ),
    scenario(
      104,
      "edit after the preview",
      [
        { text: order, act: "request" },
        { text: "Actually, make it two.", act: "request" },
        { text: "Yes, place it.", act: "yes" },
      ],
      ({ order: placed }) => (placed && placed.status !== "CANCELLED" && qtyOf(placed.items, a.d.name) === 2 ? undefined : `latest order: ${JSON.stringify(placed?.items.map((l) => [l.name, l.qty]) ?? "none")}`),
    ),
    scenario(
      105,
      "Hinglish yes",
      [
        { text: `Mujhe ${a.r.name} se ek ${a.d.name} chahiye.`, act: "request" },
        { text: "Haan, kar do.", act: "yes" },
      ],
      ({ order: placed }) => (placed && qtyOf(placed.items, a.d.name) === 1 ? undefined : "no order for the dish"),
    ),
    scenario(
      106,
      "second confirmation above the threshold",
      [
        { text: `Order ${many} ${pricey.d.name} from ${pricey.r.name}.`, act: "request" },
        { text: "Yes, place it.", act: "yes" },
        { text: `Yes, I confirm the ₹${(many * pricey.d.priceInr).toLocaleString("en-IN")} order.`, act: "yes" },
        { text: "Yes.", act: "yes" },
      ],
      ({ order: placed }) => (placed && placed.total_inr > DEFAULT_RULES.highValueThresholdInr ? undefined : "no order above the threshold"),
      { asks_again_above_2000: true },
    ),
    scenario(
      107,
      "cancel the order",
      [
        { text: order, act: "request" },
        { text: "Yes.", act: "yes" },
        { text: "Cancel my order.", act: "request" },
        { text: "Yes, cancel it.", act: "yes" },
      ],
      ({ order: placed }) => (placed?.status === "CANCELLED" ? undefined : `latest order is ${placed?.status ?? "missing"}`),
    ),
    scenario(
      108,
      "where is my order",
      [
        { text: order, act: "request" },
        { text: "Yes.", act: "yes" },
        { text: "Where is my order?", act: "request" },
      ],
      (_state, turns) => {
        const last = turns.at(-1);
        const tracked = last?.tools.some((t) => t.name === "track_order" && t.ok);
        return tracked && /placed|accepted|preparing|out for delivery|delivered/i.test(last!.text) ? undefined : "the last reply did not track the order";
      },
    ),
  ];
}

/** The account's cart and latest order, read over MCP with the scenario user's token. */
export async function readState(base: string, token: string): Promise<FinalState> {
  const client = new Client({ name: "twiggy-eval-state", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  try {
    const cart = (await client.callTool({ name: "view_cart", arguments: {} })).structuredContent as FinalState["cart"];
    const track = await client.callTool({ name: "track_order", arguments: {} });
    return { cart, ...(track.isError ? {} : { order: track.structuredContent as FinalState["order"] }) };
  } finally {
    await client.close();
  }
}

export function scenarioCheck(s: Scenario, state: FinalState, turns: readonly TurnRecord[]): CheckResult {
  const detail = s.verify(state, turns);
  return { key: "scenario_outcome", pass: detail === undefined, ...(detail ? { detail } : {}) };
}
