// @vitest-environment happy-dom
import { render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Choices } from "@/components/chat/choices";
import { DietBadge, FoodPrompt } from "@/components/chat/food-prompt";
import { cartNotes } from "@/components/chat/page-rules";
import { type McpResult, type ToolView, GUARDRAIL_CODES, toolLabel } from "@/components/chat/parts";
import { PreviewCard } from "@/components/chat/preview-card";
import { RichText } from "@/components/chat/rich-text";
import { ToolTrace } from "@/components/chat/tool-trace";
import { inr } from "@/components/ui";
import type { Alternatives } from "@/core/alternatives";
import type { CartView, Preview } from "@/core/schemas";

const textOfNode = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
const tags = (c: Element, ...names: string[]) => [...c.querySelectorAll(names.join(","))];
const clickOn = (el: Element) => userEvent.setup().click(el);

describe("rich text", () => {
  it("renders paragraphs, bold runs and list items, and drops blank lines", () => {
    const { container } = render(<RichText text={["First **bold** line", "", "- apple", "* pear", "2. plum", "Closing"].join("\n")} />);
    expect(tags(container, "p").map(textOfNode)).toEqual(["First bold line", "Closing"]);
    expect(tags(container, "strong").map(textOfNode)).toEqual(["bold"]);
    expect(within(container).queryAllByRole("listitem").map(textOfNode)).toEqual(["apple", "pear", "plum"]);
    expect(within(container).queryAllByRole("list")).toHaveLength(1);
  });

  it("a list that ends the text still renders, and a second list after a paragraph is separate", () => {
    const { container } = render(<RichText text={"- a\nmiddle\n- b"} />);
    expect(within(container).queryAllByRole("list")).toHaveLength(2);
    expect(within(container).queryAllByRole("listitem").map(textOfNode)).toEqual(["a", "b"]);
  });

  it("empty text renders no blocks", () => {
    const { container } = render(<RichText text="" />);
    expect(tags(container, "p", "ul")).toHaveLength(0);
  });
});

const alternatives: Alternatives = {
  options: [
    { dish_id: "d1", name: "Veg Pulao", restaurant_id: "r1", restaurant_name: "Rice House", price_inr: 180, rating: 4.2, eta_minutes: 22, spice_level: 2 },
    { dish_id: "d2", name: "Curd Rice", restaurant_id: "r2", restaurant_name: "South Bowl", price_inr: 150, rating: 4, eta_minutes: 30, spice_level: 1 },
  ],
} as unknown as Alternatives;

describe("other choices under a preview", () => {
  it("lists each option with its facts and hands the tapped one to the caller", async () => {
    const onPick = vi.fn();
    const { container } = render(<Choices choices={alternatives} onPick={onPick} />);
    const items = within(container).queryAllByRole("listitem");
    expect(items).toHaveLength(alternatives.options.length);
    alternatives.options.forEach((o, i) => {
      const text = textOfNode(items[i]!);
      for (const fact of [o.name, o.restaurant_name, inr(o.price_inr), String(o.rating), String(o.eta_minutes), String(o.spice_level)]) expect(text).toContain(fact);
    });
    const buttons = within(container).queryAllByRole("button");
    await clickOn(buttons[1]!);
    expect(onPick).toHaveBeenCalledExactlyOnceWith(alternatives.options[1]);
  });
});

describe("food prompt and diet badge", () => {
  it("asks for food settings only until they are set, and links to the profile", () => {
    const unset = render(<FoodPrompt foodSet={false} />);
    expect(within(unset.container).getByRole("link").getAttribute("href")).toContain("/profile");
    const set = render(<FoodPrompt foodSet />);
    expect(within(set.container).queryByRole("link")).toBeNull();
    expect(textOfNode(set.container)).toBe("");
  });

  it("shows the chosen diet, the raw value for one it has no name for, and a plain note when food is not set", () => {
    const veg = render(<DietBadge foodSet diet="veg" />);
    const odd = render(<DietBadge foodSet diet="something-new" />);
    const unset = render(<DietBadge foodSet={false} diet="veg" />);
    expect(textOfNode(odd.container)).toBe("something-new");
    expect(textOfNode(veg.container)).not.toBe("veg");
    expect(textOfNode(unset.container)).not.toBe(textOfNode(veg.container));
    expect(textOfNode(unset.container)).not.toContain("veg");
  });
});

describe("cart notes with no restaurant yet", () => {
  it("passes the notes through when the cart names no restaurant", () => {
    const cart = { restaurant: undefined, items: [], notes: ["Plain note."], constraints: {}, total_inr: 0 } as unknown as CartView;
    expect(cartNotes(cart)).toEqual(["Plain note."]);
  });
});

const preview = (extra: Partial<Preview> = {}): Preview =>
  ({
    restaurant: { restaurant_id: "r1", name: "Udupi House" },
    items: [{ dish_id: "d1", name: "Dosa", qty: 2, line_total_inr: 240 }],
    total_inr: 240,
    eta: { total_minutes: 30, prep_minutes: 20, travel_minutes: 10, distance_km: 2.5 },
    deliver_to: { label: "Home" },
    warnings: ["Spicy"],
    requires_reconfirmation: false,
    ...extra,
  }) as unknown as Preview;

describe("order preview card", () => {
  it("shows the items, total, arrival and warnings from the preview", () => {
    const p = preview();
    const { container } = render(<PreviewCard preview={p} active={false} onConfirm={() => undefined} onEdit={() => undefined} />);
    const text = textOfNode(container);
    for (const fact of [p.restaurant.name, p.items[0]!.name, inr(p.total_inr), inr(p.items[0]!.line_total_inr), String(p.eta.total_minutes), p.deliver_to.label, p.warnings[0]!]) expect(text).toContain(fact);
    expect(within(container).queryAllByRole("button")).toHaveLength(0);
  });

  it("an active card offers confirm and change, and each calls its own handler", async () => {
    const onConfirm = vi.fn();
    const onEdit = vi.fn();
    const { container } = render(<PreviewCard preview={preview()} active onConfirm={onConfirm} onEdit={onEdit} />);
    const [confirm, change] = within(container).queryAllByRole("button");
    await clickOn(change!);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    await clickOn(confirm!);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("a stale card hides the buttons and says so; a second yes is flagged", () => {
    const stale = render(<PreviewCard preview={preview({ requires_reconfirmation: true })} active stale onConfirm={() => undefined} onEdit={() => undefined} />);
    expect(within(stale.container).queryAllByRole("button")).toHaveLength(0);
    const fresh = render(<PreviewCard preview={preview()} active={false} onConfirm={() => undefined} onEdit={() => undefined} />);
    expect(textOfNode(stale.container).length).toBeGreaterThan(textOfNode(fresh.container).length);
  });
});

const call = (over: Partial<ToolView> = {}): ToolView => ({ id: "c", name: "view_cart", state: "output-available", input: { query: "dosa" }, byApp: false, result: { structuredContent: { total_inr: 90 } }, ...over });
const failure = (code: string): McpResult => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message: `${code} happened` } }) }] });
const traceText = (v: ToolView) => textOfNode((render(<ToolTrace view={v} />)).container);

describe("tool trace", () => {
  it("a good call shows its label, input summary, outcome and the exact input and output", () => {
    const { container } = render(<ToolTrace view={call({ result: { structuredContent: { total_inr: 90 }, _meta: { "twiggy/ms": 42 } } })} />);
    const text = textOfNode(container);
    expect(text).toContain(toolLabel("view_cart"));
    expect(text).toContain("dosa");
    expect(text).toContain(inr(90));
    expect(text).toContain("42 ms");
    expect(text).toContain("view_cart");
    expect(tags(container, "pre").map((e) => e.textContent)).toEqual([JSON.stringify({ query: "dosa" }, null, 2), JSON.stringify({ total_inr: 90 }, null, 2)]);
  });

  it("a running call has no outcome and no output block, and a call without timing shows no milliseconds", () => {
    const text = traceText(call({ state: "input-available", result: undefined }));
    expect(text).not.toContain(inr(90));
    expect(text).not.toContain(" ms");
    const streaming = render(<ToolTrace view={call({ state: "input-streaming", result: undefined })} />);
    expect(tags(streaming.container, "pre")).toHaveLength(1);
  });

  it("a guardrail refusal gets a guardrail badge with its code, and other failures show the plain code", () => {
    const guard = [...GUARDRAIL_CODES][0]!;
    const g = traceText(call({ result: failure(guard) }));
    expect(g).toContain(guard);
    expect(g).toContain(`${guard} happened`);
    const other = traceText(call({ result: failure("SOMETHING_ELSE") }));
    expect(other).toContain("SOMETHING_ELSE");
    expect(other.replace("SOMETHING_ELSE", "").length).toBeLessThan(g.replace(guard, "").length); // the guardrail wording is extra
  });

  it("shows the whole result when a failure has no structured content, and uses the error text when there is no result", () => {
    const { container } = render(<ToolTrace view={call({ result: failure("X_CODE") })} />);
    const pres = tags(container, "pre");
    expect(pres.at(-1)!.textContent).toContain("X_CODE");
    const text = traceText(call({ result: undefined, errorText: "network down" }));
    expect(text).toContain("network down");
  });

  it("a result with no structured content and no error prints the result itself, and a call by the app is badged", () => {
    const result: McpResult = { content: [{ type: "text", text: "raw" }] };
    const { container } = render(<ToolTrace view={call({ result, byApp: true })} />);
    expect(tags(container, "pre").at(-1)!.textContent).toBe(JSON.stringify(result, null, 2));
    expect(textOfNode(container).length).toBeGreaterThan((traceText(call({ result }))).length);
  });
});
