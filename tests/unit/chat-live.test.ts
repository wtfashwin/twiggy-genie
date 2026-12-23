import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { autoSendsTranscript, cartRefreshKey, chatRequest, newestOnly, onWaitData, outputKey, trackingProblem, waitLine } from "@/components/chat/live";
import { argSummary, outcome, type ToolView } from "@/components/chat/parts";
import { MAX_CHAT_MESSAGES } from "@/server/agent/policy";

const tool = (name: string, state: string, id = name): UIMessage["parts"][number] =>
  ({ type: `tool-${name}`, toolCallId: id, state, input: {} }) as unknown as UIMessage["parts"][number];
const msg = (...parts: UIMessage["parts"]): UIMessage => ({ id: "m", role: "assistant", parts });

describe("autoSendsTranscript", () => {
  it.each(["yes", "ok", "haan", "हाँ", "haan kar do"])("holds %j for a tap", (text) => {
    expect(autoSendsTranscript(text, false)).toBe(false);
  });
  it.each(["something spicy under 300", "haan do", "make it two"])("sends %j", (text) => {
    expect(autoSendsTranscript(text, false)).toBe(true);
  });
  it("never sends while busy", () => {
    expect(autoSendsTranscript("paneer biryani", true)).toBe(false);
  });
});

describe("cartRefreshKey", () => {
  it("changes when a cart tool finishes inside a streaming message", () => {
    const running = cartRefreshKey([msg(tool("add_to_cart", "input-available"))], "streaming");
    const done = cartRefreshKey([msg(tool("add_to_cart", "output-available"))], "streaming");
    expect(done).not.toBe(running);
  });
  it("ignores read-only tools", () => {
    const before = cartRefreshKey([msg()], "streaming");
    expect(cartRefreshKey([msg(tool("search_restaurants", "output-available"))], "streaming")).toBe(before);
  });
  it("counts each cart tool once", () => {
    const one = cartRefreshKey([msg(tool("add_to_cart", "output-available", "a"))], "streaming");
    const two = cartRefreshKey([msg(tool("add_to_cart", "output-available", "a"), tool("clear_cart", "output-available", "b"))], "streaming");
    expect(two).not.toBe(one);
  });
});

describe("cartRefreshKey on errors", () => {
  it("ignores a failed cart tool", () => {
    const before = cartRefreshKey([msg()], "streaming");
    expect(cartRefreshKey([msg(tool("add_to_cart", "output-error"))], "streaming")).toBe(before);
  });
});

describe("trackingProblem", () => {
  it("reports a closed source that got a plain error", () => {
    expect(trackingProblem(new Event("error"), true)).toBe("Live tracking unavailable.");
  });
  it("stays quiet while EventSource is retrying", () => {
    expect(trackingProblem(new Event("error"), false)).toBeUndefined();
  });
  it("shows the server's message", () => {
    expect(trackingProblem(new MessageEvent("error", { data: '{"message":"Order gone"}' }), false)).toBe("Order gone");
  });
});

describe("outcome", () => {
  const view = (name: string, structuredContent: Record<string, unknown>): ToolView => ({ id: "t", name, state: "output-available", input: {}, result: { structuredContent }, byApp: false });
  it("shows the refund of a cancelled order", () => {
    expect(outcome(view("cancel_order", { refund_inr: 250 }))).toContain("cancelled, refund");
  });
  it("shows nothing for a cancel_order result that only asks a question", () => {
    expect(outcome(view("cancel_order", { question: "Cancel order 42?" }))).toBe("");
  });
  it("shows only the total for a finished preview, since the chip title already says preview", () => {
    expect(outcome(view("preview_order", { total_inr: 312 }))).toBe("₹312");
  });
  it("shows nothing for a tool it does not know", () => {
    expect(outcome(view("suggest_dishes", { dishes: [] }))).toBe("");
  });
});

describe("newestOnly", () => {
  const later = <T>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const p = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
    return { p, resolve, reject };
  };
  it("drops an older response that lands after a newer one", async () => {
    const seen: string[] = [];
    const { track } = newestOnly<string>((v) => seen.push(v));
    const a = later<string>();
    const b = later<string>();
    track(a.p);
    track(b.p);
    b.resolve("new");
    a.resolve("old");
    await Promise.all([a.p, b.p]);
    expect(seen).toEqual(["new"]);
  });
  it("drops a response after cancel and ignores failures", async () => {
    const seen: string[] = [];
    const { track, cancel } = newestOnly<string>((v) => seen.push(v));
    const a = later<string>();
    track(a.p);
    cancel();
    a.resolve("late");
    await a.p;
    const f = later<string>();
    track(f.p);
    f.reject(new Error("down"));
    await f.p.catch(() => undefined);
    expect(seen).toEqual([]);
  });
});

describe("chatRequest", () => {
  it("sends the transport's default fields with only the newest messages the server reads", () => {
    const messages = Array.from({ length: MAX_CHAT_MESSAGES + 5 }, (_, i) => ({ id: `m${i}`, role: "user", parts: [] }) as UIMessage);
    expect(chatRequest({ body: { model: "m" }, id: "c1", messages, trigger: "submit-message", messageId: undefined }).body).toEqual({
      model: "m",
      id: "c1",
      messages: messages.slice(5),
      trigger: "submit-message",
      messageId: undefined,
    });
  });
});

describe("argSummary", () => {
  const view = (input: Record<string, unknown>): ToolView => ({ id: "t1", name: "search_restaurants", state: "output-available", input, byApp: false });

  it("treats null inputs as not given", () => {
    expect(argSummary(view({ query: "dosa", cuisine: null, max_spice: null, min_spice: null, max_price: null }))).toBe("“dosa”");
  });

  it("still shows a spice limit of zero", () => {
    expect(argSummary(view({ max_spice: 0 }))).toBe("spice ≤ 0");
  });
});

describe("waitLine", () => {
  const text = (t: string): UIMessage["parts"][number] => ({ type: "text", text: t });
  const waitAt = (key: string) => ({ seconds: 20, key });
  it("shows the wait while the turn streams and nothing new has arrived", () => {
    const key = outputKey([msg()]);
    expect(waitLine(waitAt(key), key, "streaming")).toBe("Waiting for the free model quota, about 20 s");
  });
  it("hides when text or a tool part arrives", () => {
    const before = outputKey([msg()]);
    expect(waitLine(waitAt(before), outputKey([msg(text("Hi"))]), "streaming")).toBeUndefined();
    expect(waitLine(waitAt(before), outputKey([msg(tool("search_restaurants", "input-available"))]), "streaming")).toBeUndefined();
  });
  it("hides when text grows or a tool part advances", () => {
    const grown = outputKey([msg(text("Hi"))]);
    expect(waitLine(waitAt(grown), outputKey([msg(text("Hi there"))]), "streaming")).toBeUndefined();
    const running = outputKey([msg(tool("add_to_cart", "input-available"))]);
    expect(waitLine(waitAt(running), outputKey([msg(tool("add_to_cart", "output-available"))]), "streaming")).toBeUndefined();
  });
  it("shows a wait that comes before any output, while the chat still says submitted", () => {
    // The AI SDK keeps status "submitted" until the first part is written; a start chunk and a transient part write none.
    const key = outputKey([msg()]);
    expect(waitLine(waitAt(key), key, "submitted")).toBe("Waiting for the free model quota, about 20 s");
  });
  it("hides when the turn is over or nothing waited", () => {
    const key = outputKey([msg()]);
    expect(waitLine(waitAt(key), key, "ready")).toBeUndefined();
    expect(waitLine(undefined, key, "streaming")).toBeUndefined();
  });
});

describe("onWaitData", () => {
  it("keys the wait to the newest output even when it arrives right after another chunk", () => {
    let messages = [msg()];
    const seen: { seconds: number; key: string }[] = [];
    const onData = onWaitData(() => messages, (w) => seen.push(w));
    messages = [msg(tool("search_restaurants", "output-available"))];
    onData({ type: "data-wait", data: { seconds: 9 } });
    onData({ type: "data-other" });
    expect(seen).toEqual([{ seconds: 9, key: outputKey(messages) }]);
    expect(waitLine(seen[0], outputKey(messages), "streaming")).toBe("Waiting for the free model quota, about 9 s");
  });
});
