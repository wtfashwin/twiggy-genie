// @vitest-environment happy-dom
import { render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Message, type MessageActions } from "@/components/chat/message";
import { toolLabel } from "@/components/chat/parts";
import type { Alternatives } from "@/core/alternatives";
import { FakeEventSource, installServer } from "./support/network";

const asMessage = (role: "user" | "assistant", parts: Record<string, unknown>[]): UIMessage => ({ id: "m1", role, parts }) as unknown as UIMessage;
const toolPart = (name: string, output: unknown, extra: Record<string, unknown> = {}) => ({ type: `tool-${name}`, toolCallId: `${name}-1`, state: "output-available", input: {}, output, ...extra });
const ok = (structuredContent: Record<string, unknown>) => ({ structuredContent });
const failed = (code: string) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message: `${code} message` } }) }] });

const preview = {
  restaurant: { restaurant_id: "r1", name: "Udupi House" },
  items: [{ dish_id: "d1", name: "Dosa", qty: 1, line_total_inr: 120 }],
  total_inr: 120,
  eta: { total_minutes: 30, prep_minutes: 20, travel_minutes: 10, distance_km: 2 },
  deliver_to: { label: "Home" },
  warnings: [],
  requires_reconfirmation: false,
};
const alternatives = { options: [{ dish_id: "d9", name: "Veg Pulao", restaurant_id: "r2", restaurant_name: "Rice House", price_inr: 180, rating: 4.2, eta_minutes: 22, spice_level: 2 }] } as unknown as Alternatives;

let send: ReturnType<typeof vi.fn<MessageActions["send"]>>;
let edit: ReturnType<typeof vi.fn<MessageActions["edit"]>>;
let actions: MessageActions;
beforeEach(() => {
  send = vi.fn<MessageActions["send"]>();
  edit = vi.fn<MessageActions["edit"]>();
  actions = { send, edit };
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  installServer();
});
afterEach(() => vi.unstubAllGlobals());

const user = () => userEvent.setup();
const textOfNode = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
const traces = (c: Element) => c.querySelectorAll("details");
const show = (message: UIMessage, props: { latest?: boolean; stale?: boolean } = {}) => render(<Message message={message} latest={props.latest ?? true} stale={props.stale} actions={actions} />);
const buttons = (c: HTMLElement) => within(c).queryAllByRole("button") as HTMLButtonElement[];
const clickOn = (el: Element) => user().click(el);

describe("a user message", () => {
  it("shows the text parts and leaves other parts out", async () => {
    const { container } = show(asMessage("user", [{ type: "text", text: "first" }, { type: "file", url: "x" }, { type: "text", text: "second" }]));
    expect(textOfNode(container)).toBe("firstsecond");
  });
});

describe("an assistant message", () => {
  it("shows text as rich text, skips blank text and parts that are not tool calls, and traces tool calls", async () => {
    const message = asMessage("assistant", [{ type: "text", text: "Hello **you**" }, { type: "text", text: "   " }, { type: "step-start" }, toolPart("view_cart", ok({ total_inr: 5 }))]);
    const { container } = show(message);
    const text = textOfNode(container);
    expect(text).toContain("Hello you");
    expect(text).toContain(toolLabel("view_cart"));
    expect([...traces(container)]).toHaveLength(1);
  });

  it("offers swap choices only on the newest message, and a pick sends the swap with the dish id", async () => {
    const message = asMessage("assistant", [{ type: "data-alternatives", data: alternatives }]);
    const old = show(message, { latest: false });
    expect(buttons(old.container)).toHaveLength(0);
    const fresh = show(message);
    await clickOn(buttons(fresh.container)[0]!);
    const pick = alternatives.options[0]!;
    expect(send).toHaveBeenCalledTimes(1);
    const [text, metadata] = send.mock.calls[0]!;
    expect(text).toContain(pick.name);
    expect(metadata).toEqual({ swap: { dish_id: pick.dish_id } });
  });
});

describe("a question from Genie", () => {
  const ask = (input: Record<string, unknown>) => asMessage("assistant", [toolPart("ask_user", ok({}), { input })]);

  it("shows the question with one button per option, and a tap sends that option", async () => {
    const options = ["Mild", "Hot"];
    const { container } = show(ask({ question: "How spicy?", options }));
    expect(textOfNode(container)).toContain("How spicy?");
    expect([...traces(container)]).toHaveLength(0); // no trace chip for a question
    expect(buttons(container).map((b) => b.textContent)).toEqual(options);
    await clickOn(buttons(container)[1]!);
    expect(send).toHaveBeenCalledWith(options[1]);
  });

  it("options are off on an older message, and a question may have no options or no text", async () => {
    const old = show(ask({ question: "Q?", options: ["A"] }), { latest: false });
    expect(buttons(old.container)[0]!.disabled).toBe(true);
    const bare = show(ask({}));
    expect(buttons(bare.container)).toHaveLength(0);
    const empty = show(ask({ question: "Q?", options: [] }));
    expect(buttons(empty.container)).toHaveLength(0);
  });
});

describe("an order summary in a message", () => {
  const withPreview = (...more: Record<string, unknown>[]) => asMessage("assistant", [toolPart("preview_order", ok(preview)), ...more]);

  it("shows the card, and its buttons confirm the order or ask to change it", async () => {
    const { container } = show(withPreview());
    expect(textOfNode(container)).toContain(preview.restaurant.name);
    const [confirm, change] = buttons(container).slice(-2);
    await clickOn(confirm!);
    expect(send).toHaveBeenCalledTimes(1);
    await clickOn(change!);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("has no buttons once an order was placed after it in the same message, or when it is not the newest, or when stale", async () => {
    const placed = show(withPreview(toolPart("place_order", ok({ order_id: "o1" }))));
    const live = show(withPreview());
    expect(buttons(live.container).length).toBeGreaterThan(buttons(placed.container).length);
    const old = show(withPreview(), { latest: false });
    expect(buttons(old.container)).toHaveLength(0);
    const stale = show(withPreview(), { stale: true });
    expect(buttons(stale.container)).toHaveLength(0);
  });

  it("a failed order after it does not close the summary, and a failed or unfinished preview shows no card", async () => {
    const afterFail = show(withPreview(toolPart("place_order", failed("OUT_OF_STOCK"))));
    expect(buttons(afterFail.container).length).toBeGreaterThanOrEqual(2);
    const bad = show(asMessage("assistant", [toolPart("preview_order", failed("OUT_OF_STOCK"))]));
    expect(textOfNode(bad.container)).not.toContain(preview.restaurant.name);
    const running = show(asMessage("assistant", [toolPart("preview_order", undefined, { state: "input-available" })]));
    expect(textOfNode(running.container)).not.toContain(preview.restaurant.name);
    const empty = show(asMessage("assistant", [toolPart("preview_order", { structuredContent: undefined })]));
    expect(textOfNode(empty.container)).not.toContain(preview.restaurant.name);
  });
});

describe("a placed order in a message", () => {
  it("starts live tracking for the order id the server returned", async () => {
    show(asMessage("assistant", [toolPart("place_order", ok({ order_id: "ord_77" }))]));
    expect(FakeEventSource.all.at(-1)!.url).toContain("ord_77");
  });

  it("a refusal that needs a second yes offers yes and no on the newest message, and no tracking", async () => {
    const message = asMessage("assistant", [toolPart("place_order", failed("RECONFIRMATION_REQUIRED"))]);
    const { container } = show(message);
    expect(FakeEventSource.all).toHaveLength(0);
    const [yes, no] = buttons(container).slice(-2);
    await clickOn(yes!);
    expect(send).toHaveBeenCalledTimes(1);
    await clickOn(no!);
    expect(edit).toHaveBeenCalledTimes(1);
    const old = show(message, { latest: false });
    expect(buttons(old.container)).toHaveLength(0);
    const other = show(asMessage("assistant", [toolPart("place_order", failed("OUT_OF_STOCK"))]));
    expect(within(other.container).queryByRole("button")).toBeNull();
  });
});
