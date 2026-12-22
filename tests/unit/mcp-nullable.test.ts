import { describe, expect, it } from "vitest";
import * as z from "zod";

import { acceptNullForOptional, withoutNulls } from "@/server/mcp/nullable";

const input = z.object({
  dish_id: z.string().min(1),
  max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level"),
  exclude: z.array(z.string()).max(2).optional(),
});
const relaxed = acceptNullForOptional(input);

describe("acceptNullForOptional", () => {
  it("accepts null on optional fields and changes nothing else", () => {
    expect(relaxed.parse({ dish_id: "D1", max_spice: null, exclude: null })).toEqual({ dish_id: "D1", max_spice: null, exclude: null });
    expect(relaxed.parse({ dish_id: "D1" })).toEqual({ dish_id: "D1" });
    expect(relaxed.safeParse({ dish_id: null }).success).toBe(false);
    expect(relaxed.safeParse({ dish_id: "D1", max_spice: 6 }).success).toBe(false);
    expect(relaxed.safeParse({ dish_id: "D1", exclude: ["a", "b", "c"] }).success).toBe(false);
  });

  it("advertises null in the JSON Schema and keeps each description once", () => {
    const json = z.toJSONSchema(relaxed, { io: "input" }) as { properties: Record<string, unknown>; required: string[] };
    expect(json.required).toEqual(["dish_id"]);
    expect(json.properties.dish_id).toEqual({ type: "string", minLength: 1 });
    expect(json.properties.max_spice).toEqual({
      description: "Maximum spice level",
      anyOf: [{ type: "integer", minimum: 0, maximum: 5 }, { type: "null" }],
    });
  });
});

describe("withoutNulls", () => {
  it("drops null keys and keeps other falsy values", () => {
    expect(withoutNulls({ a: null, b: 0, c: false, d: "", e: [] })).toEqual({ b: 0, c: false, d: "", e: [] });
  });
});
