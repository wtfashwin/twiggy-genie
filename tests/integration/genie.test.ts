import { readUIMessageStream, simulateReadableStream, type UIMessage, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, it } from "vitest";

import { GUARDRAIL_CODES, toolError, toolView } from "@/components/chat/parts";
import { genieTurn } from "@/server/agent/genie";
import type { ResolvedModel } from "@/server/agent/models";
import { getCatalogue } from "@/server/services/catalogue";
import { verifyApiToken } from "@/server/services/tokens";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

type StreamPart = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
type CallOptions = Parameters<MockLanguageModelV4["doStream"]>[0];

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const say = (text: string): StreamPart[] => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
];
const callTool = (toolName: string, input: Record<string, unknown>): StreamPart[] => [
  { type: "tool-call", toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) },
  { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
];

/** A model that plays back one scripted response per step and records what it was given. */
function scripted(steps: StreamPart[][]): { model: ResolvedModel; calls: CallOptions[] } {
  const calls: CallOptions[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      calls.push(options);
      return { stream: simulateReadableStream({ chunks: steps[calls.length - 1] ?? say("Done.") }) };
    },
  });
  return { model: { id: "mock:scripted", provider: "openrouter", model }, calls };
}

async function turn(userId: string, messages: UIMessage[], model: ResolvedModel) {
  const stream = await genieTurn({ userId, messages, model });
  const [forChunks, forMessage] = stream.tee();
  const chunks: UIMessageChunk[] = [];
  const reading = (async () => {
    const reader = forChunks.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
  })();
  let message: UIMessage | undefined;
  for await (const m of readUIMessageStream({ stream: forMessage })) message = m;
  await reading;
  const text = (message?.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ");
  return { chunks, message: message!, text };
}

let seq = 0;
const user = (text: string): UIMessage => ({ id: `u${++seq}`, role: "user", parts: [{ type: "text", text }] });
const toolNames = (options: CallOptions) => (options.tools ?? []).map((t) => t.name).sort();

/** The assistant message Genie would have streamed after calling preview_order. */
function previewMessage(preview: Record<string, unknown>): UIMessage {
  return {
    id: `a${++seq}`,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "preview_order",
        toolCallId: `prev-${seq}`,
        state: "output-available",
        input: {},
        output: { content: [{ type: "text", text: JSON.stringify(preview) }], structuredContent: preview, isError: false },
      },
      { type: "text", text: String(preview.message_for_user) },
    ],
  } as UIMessage;
}

async function newUser(profile: { diet: string; allergens?: string[]; city: string; budget?: number }) {
  const token = await mintToken(profile);
  const { userId } = (await verifyApiToken(token))!;
  return { token, userId, client: await connect(token) };
}

/** An open Bengaluru dish that is safe for a veg, peanut-free user, priced between min and max. */
async function safeDish(min: number, max: number) {
  const cat = await getCatalogue();
  return [...cat.dishes.values()].find((d) => {
    const r = cat.restaurants.get(d.restaurantId)!;
    return r.city === "Bengaluru" && r.isOpen && d.vegType === "veg" && !d.allergens.includes("peanut") && d.priceInr >= min && d.priceInr <= max;
  })!;
}

beforeAll(async () => {
  await setupDb();
});

describe("Genie agent", () => {
  it("never gives the model place_order, and offers ask_user", async () => {
    const { userId } = await newUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const { model, calls } = scripted([say("Hi! What are you craving?")]);
    const { text } = await turn(userId, [user("hi")], model);
    expect(text).toContain("craving");
    const names = toolNames(calls[0]!);
    expect(names).not.toContain("place_order");
    expect(names).toEqual(expect.arrayContaining(["ask_user", "search_restaurants", "get_menu", "add_to_cart", "preview_order", "view_cart"]));
  });

  it("streams model tool calls through MCP as a readable trace, where the profile guardrails refuse unsafe dishes", async () => {
    const { userId, client } = await newUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const cat = await getCatalogue();
    const peanut = [...cat.dishes.values()].find((d) => d.allergens.includes("peanut") && d.vegType === "veg" && cat.restaurants.get(d.restaurantId)!.isOpen)!;
    const { model, calls } = scripted([callTool("add_to_cart", { dish_id: peanut.id }), say("That dish has peanuts, so I can't add it.")]);
    const { chunks, message } = await turn(userId, [user(`add ${peanut.name}`)], model);
    // The call streams as its input, then its result, then the reply text; the chat's trace row reads from the message.
    const at = ["tool-input-available", "tool-output-available", "text-delta"].map((type) => chunks.findIndex((c) => c.type === type));
    expect(at[0]).toBeGreaterThanOrEqual(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const [row, ...others] = message.parts.flatMap((p) => toolView(p) ?? []);
    expect(others).toHaveLength(0);
    expect(row).toMatchObject({ name: "add_to_cart", input: { dish_id: peanut.id }, state: "output-available", byApp: false });
    expect(row!.result!._meta?.["twiggy/ms"]).toEqual(expect.any(Number));
    expect(toolError(row!.result)?.code).toBe("ALLERGEN_CONFLICT");
    expect(GUARDRAIL_CODES.has("ALLERGEN_CONFLICT")).toBe(true);
    expect(calls).toHaveLength(2);
    expect((await expectOk<{ items: unknown[] }>(client, "view_cart")).items).toHaveLength(0);
  });

  it("places the previewed order in code on a plain yes, without calling the model", async () => {
    const { userId, client } = await newUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const dish = await safeDish(100, 400);
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const preview = await expectOk(client, "preview_order");
    const { model, calls } = scripted([]);
    const { chunks, text } = await turn(userId, [user("something nice"), previewMessage(preview), user("yes, go ahead")], model);
    expect(calls).toHaveLength(0);
    const placed = chunks.find((c) => c.type === "tool-output-available") as { output: { structuredContent: { status: string; order_id: string } } };
    expect(placed.output.structuredContent.status).toBe("PLACED");
    expect(text).toContain("Order placed");
    const order = await expectOk<{ order_id: string }>(client, "track_order");
    expect(order.order_id).toBe(placed.output.structuredContent.order_id);
  });

  it("sends a yes with an edit, or a yes with no preview on screen, to the model", async () => {
    const { userId, client } = await newUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    const dish = await safeDish(100, 400);
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const preview = await expectOk(client, "preview_order");

    const edit = scripted([say("Sure, making it two.")]);
    await turn(userId, [user("paneer"), previewMessage(preview), user("yes but make it two")], edit.model);
    expect(edit.calls).toHaveLength(1);

    const stale = scripted([say("Here is your cart.")]);
    const other: UIMessage = { id: "a-other", role: "assistant", parts: [{ type: "text", text: "Anything else?" }] };
    await turn(userId, [user("paneer"), previewMessage(preview), user("show menu"), other, user("yes")], stale.model);
    expect(stale.calls).toHaveLength(1);
    await expectError(client, "track_order");
  });

  it.each([
    { reason: "over the user's budget", budget: 300, quantity: 2, why: "is over your ₹300 budget" },
    { reason: "above ₹2,000", budget: undefined, quantity: 10, why: "is above ₹2,000" },
  ])("asks again before placing an order $reason, and places it on the second yes", async ({ budget, quantity, why }) => {
    const { userId, client } = await newUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget });
    const dish = await safeDish(210, 400);
    await expectOk(client, "add_to_cart", { dish_id: dish.id, quantity });
    const preview = await expectOk<{ total_inr: number; requires_reconfirmation: boolean }>(client, "preview_order");
    expect(preview.requires_reconfirmation).toBe(true);
    const { model, calls } = scripted([]);

    const first = await turn(userId, [user("two of these"), previewMessage(preview), user("yes")], model);
    expect(first.text).toContain(why);
    expect(first.text).toContain(`₹${preview.total_inr.toLocaleString("en-IN")}`);
    expect(await expectError(client, "track_order")).toMatchObject({ code: "ORDER_NOT_FOUND" });

    const second = await turn(userId, [user("two of these"), previewMessage(preview), user("yes"), first.message, user("yes")], model);
    const placed = second.chunks.filter((c) => c.type === "tool-input-available") as { toolName: string; input: { reconfirmed?: boolean } }[];
    expect(placed.at(-1)).toMatchObject({ toolName: "place_order", input: { reconfirmed: true } });
    expect(second.text).toContain("Order placed");
    expect(calls).toHaveLength(0);
  });

  it("allows one clarifying question per task, then removes ask_user", async () => {
    const { userId } = await newUser({ diet: "nonveg", city: "Mumbai" });
    const first = scripted([callTool("ask_user", { question: "Biryani, pizza or a thali?", options: ["Biryani", "Pizza", "Thali"] })]);
    const asked = await turn(userId, [user("get me something nice")], first.model);
    expect(first.calls).toHaveLength(1);
    expect(asked.message.parts.some((p) => p.type === "tool-ask_user")).toBe(true);

    const next = scripted([say("Going with a thali.")]);
    await turn(userId, [user("get me something nice"), asked.message, user("not sure, you pick")], next.model);
    expect(toolNames(next.calls[0]!)).not.toContain("ask_user");
  });

  it("keeps code-placed orders out of the model's history", async () => {
    const { userId, client } = await newUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    await expectOk(client, "add_to_cart", { dish_id: (await safeDish(100, 400)).id });
    const preview = await expectOk(client, "preview_order");
    const placed = await turn(userId, [user("paneer"), previewMessage(preview), user("yes")], scripted([]).model);
    const after = scripted([say("You're welcome!")]);
    await turn(userId, [user("paneer"), previewMessage(preview), user("yes"), placed.message, user("thanks")], after.model);
    const prompt = after.calls[0]!.prompt;
    const parts = prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as Array<{ type: string; toolName?: string }>) : []));
    const toolNamesInHistory = parts.filter((p) => p.type === "tool-call" || p.type === "tool-result").map((p) => p.toolName);
    expect(toolNamesInHistory).toContain("preview_order");
    expect(toolNamesInHistory).not.toContain("place_order");
    expect(JSON.stringify(prompt)).toContain("Order placed");
  });
});

describe("Genie turn time limit", () => {
  it("ends a turn the model never answers with a clear message at the turn deadline", async () => {
    const silent = new MockLanguageModelV4({ doStream: async () => ({ stream: new ReadableStream<StreamPart>() }) });
    const { userId } = await newUser({ diet: "veg", city: "Bengaluru" });
    const started = Date.now();
    const stream = await genieTurn({ userId, messages: [user("hi")], model: { id: "mock:silent", provider: "openrouter", model: silent }, turnTimeoutMs: 1_000 });
    const chunks: UIMessageChunk[] = [];
    const reader = stream.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(chunks).toContainEqual({ type: "error", errorText: "Genie took too long to answer. Check your cart and orders before trying again." });
  });
});
