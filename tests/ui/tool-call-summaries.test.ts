import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { argSummary, GUARDRAIL_CODES, outcome, textOf, toolError, toolLabel, toolView, traceLabel, type McpResult, type ToolView } from "@/components/chat/parts";
import { inr } from "@/components/ui";

type Part = UIMessage["parts"][number];
const part = (p: Record<string, unknown>) => p as unknown as Part;

const view = (name: string, structuredContent?: Record<string, unknown>, input: Record<string, unknown> = {}): ToolView => ({
  id: "c1",
  name,
  state: "output-available",
  input,
  result: structuredContent ? { structuredContent } : undefined,
  byApp: false,
});

describe("reading a tool call out of a message part", () => {
  it("takes the name from a static tool part and keeps its state, input and output", () => {
    const output = { structuredContent: { total_inr: 10 } };
    const v = toolView(part({ type: "tool-add_to_cart", toolCallId: "call-1", state: "output-available", input: { dish_id: "d" }, output }))!;
    expect(v.name).toBe("add_to_cart");
    expect(v.id).toBe("call-1");
    expect(v.state).toBe("output-available");
    expect(v.input).toEqual({ dish_id: "d" });
    expect(v.result).toBe(output);
  });

  it("takes the name from a dynamic tool part", () => {
    expect(toolView(part({ type: "dynamic-tool", toolName: "anything_new", toolCallId: "x", state: "input-available" }))?.name).toBe("anything_new");
  });

  it("is nothing for a part that is not a tool call, and a missing input reads as empty", () => {
    expect(toolView(part({ type: "text", text: "hi", toolCallId: "x" }))).toBeUndefined();
    expect(toolView(part({ type: "tool-view_cart", toolCallId: "x", state: "input-streaming" }))?.input).toEqual({});
  });

  it("marks a call as made by the app when its id says so, and passes an error text through", () => {
    const byApp = toolView(part({ type: "tool-place_order", toolCallId: "code-7", state: "output-error", errorText: "boom" }))!;
    expect(byApp.byApp).toBe(true);
    expect(byApp.errorText).toBe("boom");
    expect(toolView(part({ type: "tool-place_order", toolCallId: "m-7", state: "output-available" }))!.byApp).toBe(false);
  });
});

describe("plain words for a tool call", () => {
  it("a known tool has its own wording and an unknown one a shared fallback", () => {
    expect(toolLabel("get_menu")).not.toBe(toolLabel("not_a_real_tool"));
    expect(toolLabel("not_a_real_tool")).toBe(toolLabel("another_unknown"));
  });

  it("a finished good call may read differently from a running one; a failed or unfinished one keeps the running wording", () => {
    expect(traceLabel("place_order", true)).not.toBe(traceLabel("place_order", false));
    expect(traceLabel("place_order", false)).toBe(toolLabel("place_order"));
    expect(traceLabel("get_menu", true)).toBe(toolLabel("get_menu"));
  });
});

describe("one line of the call's inputs", () => {
  it("names every given input once, in one line separated by the same mark", () => {
    const input = {
      query: "q-text",
      cuisine: "c-text",
      restaurant_id: "r-id",
      dish_id: "d-id",
      quantity: 3,
      max_price: 250,
      max_total_inr: 900,
      max_eta_minutes: 40,
      veg: true,
      min_spice: 1,
      max_spice: 4,
      reconfirmed: true,
      question: "ask-text",
    };
    const line = argSummary(view("x", undefined, input));
    for (const value of ["q-text", "c-text", "r-id", "d-id", "ask-text"]) expect(line).toContain(value);
    for (const value of [3, 250, 900, 40, 1, 4]) expect(line).toContain(String(value));
    expect(line.split(" · ")).toHaveLength(Object.keys(input).length - 1); // quantity shares the dish's entry
  });

  it("shows a dish without a quantity when none was given, and a spice of 0 but not a null one", () => {
    expect(argSummary(view("x", undefined, { dish_id: "d-id" }))).toBe("d-id");
    expect(argSummary(view("x", undefined, { dish_id: "d-id", quantity: null }))).toBe("d-id");
    expect(argSummary(view("x", undefined, { min_spice: 0, max_spice: 0 })).split(" · ")).toHaveLength(2);
    expect(argSummary(view("x", undefined, { min_spice: null, max_spice: null }))).toBe("");
  });

  it("is empty for an empty input", () => {
    expect(argSummary(view("x"))).toBe("");
  });
});

describe("the error inside a tool result", () => {
  const failed = (text: string | undefined): McpResult => ({ isError: true, content: text === undefined ? undefined : [{ type: "text", text }] });

  it("is nothing for a result that did not fail or has no result", () => {
    expect(toolError(undefined)).toBeUndefined();
    expect(toolError({ isError: false, content: [{ type: "text", text: "{}" }] })).toBeUndefined();
  });

  it("reads the error object the server sent", () => {
    const error = { code: "OUT_OF_STOCK", message: "gone", hint: "pick another" };
    expect(toolError(failed(JSON.stringify({ error })))).toEqual(error);
  });

  it("falls back to the raw text when the JSON has no error object, or is not JSON", () => {
    expect(toolError(failed(JSON.stringify({ other: 1 })))).toEqual({ code: "ERROR", message: JSON.stringify({ other: 1 }) });
    expect(toolError(failed("plain failure"))).toEqual({ code: "ERROR", message: "plain failure" });
  });

  it("has a generic message when the failure carries no text", () => {
    const e = toolError(failed(undefined))!;
    expect(e.code).toBe("ERROR");
    expect(e.message).toBe("Tool failed");
  });

  it("lists guardrail refusals as a set of codes", () => {
    expect(GUARDRAIL_CODES.has("OUT_OF_STOCK")).toBe(true);
    expect(GUARDRAIL_CODES.has("ERROR")).toBe(false);
  });
});

describe("the short result on the trace line", () => {
  it("is empty without a result, and for tools that have nothing to say", () => {
    expect(outcome(view("search_restaurants"))).toBe("");
    for (const name of ["place_order", "get_profile", "unknown_tool"]) expect(outcome(view(name, { a: 1 }))).toBe("");
  });

  it("counts restaurants, singular or plural, or gives the reason there were none", () => {
    const two = outcome(view("search_restaurants", { results: [{}, {}] }));
    const one = outcome(view("search_restaurants", { results: [{}] }));
    expect(two).toContain("2");
    expect(one).toContain("1");
    expect(two.replace("2", "")).not.toBe(one.replace("1", ""));
    const reason = "nothing near you";
    expect(outcome(view("search_restaurants", { results: [], no_match_reason: reason }))).toBe(reason);
    expect(outcome(view("search_restaurants", { no_match_reason: reason }))).toBe(reason);
    expect(outcome(view("search_restaurants", { results: [] }))).not.toBe("");
  });

  it("counts menu dishes, and is zero when the list is missing", () => {
    expect(outcome(view("get_menu", { dishes: [{}, {}, {}] }))).toContain("3");
    expect(outcome(view("get_menu", {}))).toContain("0");
  });

  it("shows the cart total for cart tools and the order total for a preview", () => {
    for (const name of ["add_to_cart", "update_cart_item", "view_cart", "clear_cart"]) {
      expect(outcome(view(name, { total_inr: 1234 }))).toContain(inr(1234));
      expect(outcome(view(name, {}))).toContain(inr(0));
    }
    expect(outcome(view("preview_order", { total_inr: 5678 }))).toBe(inr(5678));
    expect(outcome(view("preview_order", {}))).toBe(inr(0));
  });

  it("shows the order status, or nothing when it is missing", () => {
    expect(outcome(view("track_order", { status: "PREPARING" }))).toBe("PREPARING");
    expect(outcome(view("track_order", {}))).toBe("");
  });

  it("shows a refund only when the cancel result carries a number", () => {
    expect(outcome(view("cancel_order", { refund_inr: 90 }))).toContain(inr(90));
    expect(outcome(view("cancel_order", { refund_inr: 0 }))).toContain(inr(0));
    expect(outcome(view("cancel_order", { refund_inr: "none" }))).toBe("");
    expect(outcome(view("cancel_order", {}))).toBe("");
  });
});

describe("the plain text of a message", () => {
  it("joins the text parts with a space and ignores other parts", () => {
    const message = { id: "m", role: "assistant", parts: [part({ type: "text", text: "one" }), part({ type: "tool-view_cart", toolCallId: "c", state: "input-available" }), part({ type: "text", text: "two" })] } as UIMessage;
    expect(textOf(message)).toBe("one two");
    expect(textOf({ id: "n", role: "assistant", parts: [] } as UIMessage)).toBe("");
  });
});
