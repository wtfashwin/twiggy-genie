import { asSchema, jsonSchema, type Tool } from "ai";
import { describe, expect, it } from "vitest";

import { compactTool } from "@/server/agent/diet";

const search = {
  description: "x",
  inputSchema: jsonSchema({
    type: "object",
    properties: { query: { type: "string", description: "long" }, max_spice: { type: "integer", minimum: 0, maximum: 5 } },
    required: ["query"],
  }),
  execute: async () => ({}),
} as unknown as Tool;

describe("Genie's model-facing schema", () => {
  it("allows null on optional properties only, and keeps their bounds and hints", async () => {
    const schema = (await asSchema(compactTool("search_restaurants", search).inputSchema).jsonSchema) as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(schema.required).toEqual(["query"]);
    expect(schema.properties.query).toEqual({ type: "string", description: "Dish, cuisine or restaurant name. Price/time caps written here apply when max_price/max_eta_minutes are unset" });
    expect(schema.properties.max_spice).toEqual({
      anyOf: [{ type: "integer", minimum: 0, maximum: 5 }, { type: "null" }],
      description: "Mild means 2 or less",
    });
  });
});
