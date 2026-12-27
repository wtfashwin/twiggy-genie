import { asSchema, dynamicTool, jsonSchema } from "ai";
import { describe, expect, it } from "vitest";

import { compactTool, compactTools, conversationText, modelView } from "@/server/agent/diet";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const rowsOf = (text: string): { fields: string[]; rows: unknown[][]; body: Json } => {
  const body = JSON.parse(text);
  return { fields: body.dish_fields, rows: body.dishes ?? body.matching_dishes, body };
};

describe("conversationText", () => {
  it("reads only the text parts of what the user said, skipping steps and assistant replies", () => {
    const typed = "paneer wrap please";
    const reply = "assistant words";
    const text = conversationText([
      { id: "a", role: "user", parts: [{ type: "step-start" }, { type: "text", text: typed }] },
      { id: "b", role: "assistant", parts: [{ type: "text", text: reply }] },
    ]);
    expect(text).toBe(typed);
    expect(text).not.toContain(reply);
  });
});

describe("modelView dish rows", () => {
  it("pads a dish that lacks a field with null, in the order the header lists", () => {
    const partial = { dish_id: "x-1", name: "Partial dish" };
    const { fields, rows } = rowsOf(modelView("get_menu", { structuredContent: { dishes: [partial] } }).text);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(fields.length);
    expect(rows[0]![fields.indexOf("dish_id")]).toBe(partial.dish_id);
    expect(rows[0]![fields.indexOf("name")]).toBe(partial.name);
    for (const [i, field] of fields.entries()) if (field !== "dish_id" && field !== "name") expect(rows[0]![i]).toBeNull();
  });

  it("takes sold-out dishes out of the rows and names them once", () => {
    const available = { dish_id: "a-1", name: "Available dish" };
    const gone = { dish_id: "g-1", name: "Gone dish", sold_out: true };
    const { rows, fields, body } = rowsOf(modelView("get_menu", { structuredContent: { dishes: [available, gone] } }).text);
    expect(rows.map((r) => r[fields.indexOf("dish_id")])).toEqual([available.dish_id]);
    expect(body.sold_out_dishes).toEqual([gone.name]);
  });

  it("does not add a sold-out list when every dish can be ordered", () => {
    const { body } = rowsOf(modelView("get_menu", { structuredContent: { dishes: [{ dish_id: "a", name: "n" }] } }).text);
    expect(body.sold_out_dishes).toBeUndefined();
  });
});

describe("modelView when the result is not JSON", () => {
  it("falls back to the joined text parts", () => {
    const parts = ["first line", "second line"];
    const view = modelView("get_menu", { isError: true, content: parts.map((text) => ({ type: "text", text })) });
    expect(view).toEqual({ text: parts.join("\n"), isError: true });
  });

  it("falls back to the raw output when a content part has no text", () => {
    const output = { content: [{ type: "image" }] };
    expect(modelView("get_menu", output).text).toBe(JSON.stringify(output));
  });

  it("falls back to the raw output when there is no content at all", () => {
    const output = { isError: false };
    expect(modelView("get_menu", output)).toEqual({ text: JSON.stringify(output), isError: false });
  });

  it.each([undefined, null, "plain words", 42])("shows a non-object output (%s) as JSON and not as an error", (output) => {
    expect(modelView("get_menu", output)).toEqual({ text: JSON.stringify(output ?? null), isError: false });
  });
});

describe("compactTool schema edge cases", () => {
  it("leaves a schema with no properties as it is", async () => {
    const tool = dynamicTool({ inputSchema: jsonSchema({ type: "object" }), execute: async () => ({}) });
    const schema = (await asSchema(compactTool("add_to_cart", tool).inputSchema).jsonSchema) as Json;
    expect(schema.type).toBe("object");
    expect(schema.properties).toBeUndefined();
  });

  it("keeps a boolean property schema untouched and the guard parameter out for Genie", async () => {
    const tool = dynamicTool({
      inputSchema: jsonSchema({ type: "object", properties: { anything: true, restaurant_id: { type: "string" }, dish_id: { type: "string" } } } as never),
      execute: async () => ({}),
    });
    const schema = (await asSchema(compactTool("add_to_cart", tool).inputSchema).jsonSchema) as Json;
    expect(schema.properties.anything).toBe(true);
    expect(schema.properties.restaurant_id).toBeUndefined();
    expect(Object.keys(schema.properties)).toContain("dish_id");
  });
});

describe("compactTools", () => {
  it("compacts every tool of a set under its own name and keeps the names", async () => {
    const original = "An original description. ".repeat(12);
    const make = () => dynamicTool({ description: original, inputSchema: jsonSchema({ type: "object", properties: {} }), execute: async () => ({}) });
    const set = compactTools({ add_to_cart: make(), brand_new_tool: make() });
    expect(Object.keys(set)).toEqual(["add_to_cart", "brand_new_tool"]);
    expect(set.add_to_cart!.description).not.toBe(original);
    expect(set.brand_new_tool!.description).toBe(original);
    const out = await set.add_to_cart!.toModelOutput!({ toolCallId: "1", input: {}, output: { structuredContent: { keep: 1, _meta: 2 } } });
    expect(out).toEqual({ type: "text", value: JSON.stringify({ keep: 1 }) });
  });
});
