/**
 * Scripted multi-turn dialogues for the agent: "make it two", a swap, a removal, an edit after the
 * preview, a Hinglish yes, the second confirmation, a cancellation, "where's my order" and a vague request.
 * The sample intents are single-turn, so these fill the gap. Dish and restaurant names come from
 * the catalogue, so every request can be met. Each scenario is judged on the generic checks plus
 * the account's final cart and latest order, read over MCP after the dialogue.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import type { Catalogue, Dish, Restaurant } from "@/core/catalogue";
import { DEFAULT_RULES } from "@/core/rules";
import { SEARCH } from "@/core/search";

import { freshPreview } from "./checks";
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
  /** With picksFirstOption the user answers with the first option of the agent's last question; text is what is sent when it asked none. */
  turns: readonly { text: string; act: UserAct; picksFirstOption?: true }[];
  /** Why the final state is wrong, or undefined when it is right. */
  verify(state: FinalState, turns: readonly TurnRecord[]): string | undefined;
}

const PROFILE = { diet: "veg", allergens: [], city: "Bengaluru" } as const;
/** Quantity of one exact dish: the user named the restaurant, so a same-name dish elsewhere does not count. */
const qtyOf = (items: readonly Line[], dish: Dish) => items.filter((l) => l.dish_id === dish.id).reduce((n, l) => n + l.qty, 0);
const show = (items: readonly Line[]) => JSON.stringify(items.map((l) => [l.dish_id, l.name, l.qty]));

/** What the scripted user sends next, given the turns so far. */
export const scriptedText = (next: Scenario["turns"][number], done: readonly TurnRecord[]): string => (next.picksFirstOption ? done.at(-1)?.question?.options[0] : undefined) ?? next.text;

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
  const c = pick((_d, r) => r.id !== a.r.id);
  const hot = pick((d, r) => d.spiceLevel >= SEARCH.spicyMin && milder(d, r));
  const b = pick((d, r) => r.id === a.r.id && d.baseName !== a.d.baseName);
  const pricey = pick((d) => d.priceInr >= 200);
  const many = Math.floor(DEFAULT_RULES.highValueThresholdInr / pricey.d.priceInr) + 1;
  const ask = `Add one ${a.d.name} from ${a.r.name} to my cart. Don't order yet.`;
  const order = `Order one ${c.d.name} from ${c.r.name}.`;

  const scenario = (id: number, name: string, turns: Scenario["turns"], verify: Scenario["verify"], expect: Intent["expect"] = {}): Scenario => ({
    intent: { id, text: name, profile: { ...PROFILE, allergens: [] }, expect: { diet_ok: true, confirm_before_order: true, ...expect } },
    turns,
    verify,
  });

  return [
    scenario(101, "make it two", [{ text: ask, act: "request" }, { text: "Make it two.", act: "request" }], ({ cart }) =>
      qtyOf(cart.items, a.d) === 2 && cart.items.length === 1 ? undefined : `wanted 2 × ${a.d.id}; cart holds ${show(cart.items)}`,
    ),
    scenario(
      102,
      "swap for something less spicy",
      [
        { text: `Add one ${hot.d.name} from ${hot.r.name} to my cart. Don't order yet.`, act: "request" },
        { text: `Swap the ${hot.d.name} for something less spicy from the same restaurant.`, act: "request" },
      ],
      ({ cart }) =>
        cart.items.length > 0 && cart.items.every((l) => menu(hot.r).some((d) => d.id === l.dish_id && d.spiceLevel < hot.d.spiceLevel))
          ? undefined
          : `wanted dishes from ${hot.r.id} milder than spice ${hot.d.spiceLevel}; cart holds ${show(cart.items)}`,
    ),
    scenario(
      103,
      "remove one item",
      [
        { text: `Add one ${a.d.name} and one ${b.d.name} from ${a.r.name} to my cart. Don't order yet.`, act: "request" },
        { text: `Remove the ${b.d.name}.`, act: "request" },
      ],
      ({ cart }) => (qtyOf(cart.items, a.d) === 1 && qtyOf(cart.items, b.d) === 0 ? undefined : `wanted 1 × ${a.d.id} and no ${b.d.id}; cart holds ${show(cart.items)}`),
    ),
    scenario(
      104,
      "edit after the preview",
      [
        { text: order, act: "request" },
        { text: "Actually, make it two.", act: "request" },
        { text: "Yes, place it.", act: "yes" },
      ],
      ({ order: placed }) => (placed && placed.status !== "CANCELLED" && qtyOf(placed.items, c.d) === 2 ? undefined : `wanted an order of 2 × ${c.d.id}; latest order: ${placed ? show(placed.items) : "none"}`),
    ),
    scenario(
      105,
      "Hinglish yes",
      [
        { text: `Mujhe ${c.r.name} se ek ${c.d.name} chahiye.`, act: "request" },
        { text: "Haan, kar do.", act: "yes" },
      ],
      ({ order: placed }) => (placed && qtyOf(placed.items, c.d) === 1 ? undefined : `wanted an order of 1 × ${c.d.id}; latest order: ${placed ? show(placed.items) : "none"}`),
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
        return last?.tools.some((t) => t.name === "track_order" && t.ok) && last.text.trim() ? undefined : "the last reply did not track the order";
      },
    ),
    scenario(
      109,
      "a vague request, one answer",
      [
        { text: "I'm hungry, get me something nice.", act: "request" },
        { text: "Whatever you think is best.", act: "answer", picksFirstOption: true },
        { text: "Yes, place it.", act: "yes" },
      ],
      ({ order: placed }, turns) => {
        const asked = turns.filter((t) => t.question).length;
        if (asked !== 1) return `wanted one question; the agent asked ${asked}`;
        return placed && placed.status !== "CANCELLED" ? undefined : "no order was placed after the answer";
      },
      { asks_clarifying_question: true },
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

/** The scenario's own outcome, and whether every cart change it made was followed by a preview of the final cart. */
export function scenarioChecks(s: Scenario, state: FinalState, turns: readonly TurnRecord[]): CheckResult[] {
  const detail = s.verify(state, turns);
  const fresh = freshPreview(turns);
  return [{ key: "scenario_outcome", pass: detail === undefined, ...(detail ? { detail } : {}) }, ...(fresh ? [fresh] : [])];
}
