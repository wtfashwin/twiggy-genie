import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";

import { cartRefreshKey, chatRequest, newestOnly, onWaitData, outputKey, trackingProblem, waitLine } from "@/components/chat/live";
import { pendingPreviewIndex } from "@/components/chat/page-rules";
import { MAX_CHAT_MESSAGES } from "@/server/agent/policy";

const part = (p: Record<string, unknown>) => p as unknown as UIMessage["parts"][number];
const message = (id: string, ...parts: Record<string, unknown>[]): UIMessage => ({ id, role: "assistant", parts: parts.map(part) });
const tool = (name: string, state: string) => ({ type: `tool-${name}`, toolCallId: `${name}-${state}`, state });

describe("cart refresh key", () => {
  it("changes when a cart tool finishes, not when other tools or unfinished cart tools appear", () => {
    const base = cartRefreshKey([message("a")], "ready");
    expect(cartRefreshKey([message("a", tool("add_to_cart", "input-available"))], "ready")).toBe(base);
    expect(cartRefreshKey([message("a", tool("search_restaurants", "output-available"))], "ready")).toBe(base);
    expect(cartRefreshKey([message("a", { type: "text", text: "hi" })], "ready")).toBe(base);
    const done = cartRefreshKey([message("a", tool("add_to_cart", "output-available"))], "ready");
    expect(done).not.toBe(base);
    expect(cartRefreshKey([message("a", tool("add_to_cart", "output-available"))], "streaming")).not.toBe(done);
  });
});

describe("tracking stream problems", () => {
  it("reads the server's message from a named error event, or says reconnecting when it has none", () => {
    const text = "order feed broke";
    expect(trackingProblem(new MessageEvent("error", { data: JSON.stringify({ message: text }) }), false)).toBe(text);
    const generic = trackingProblem(new MessageEvent("error", { data: "{}" }), false)!;
    expect(generic).toBe("Live tracking failed; reconnecting.");
    expect(generic).not.toBe(text);
  });

  it("a dropped connection is silent while the browser retries, and a message once it is closed for good", () => {
    expect(trackingProblem(new Event("error"), false)).toBeUndefined();
    expect(trackingProblem(new Event("error"), true)).toBe("Live tracking unavailable.");
  });
});

describe("newest answer wins", () => {
  it("applies only the latest promise, ignores older ones and failures, and nothing after cancel", async () => {
    const apply = vi.fn();
    const { track, cancel } = newestOnly<number>(apply);
    let resolveOld!: (v: number) => void;
    track(new Promise<number>((r) => (resolveOld = r)));
    track(Promise.resolve(2));
    await Promise.resolve();
    resolveOld(1);
    await Promise.resolve();
    expect(apply.mock.calls).toEqual([[2]]);
    track(Promise.reject(new Error("no")));
    await Promise.resolve();
    expect(apply).toHaveBeenCalledTimes(1);
    let resolveLate!: (v: number) => void;
    track(new Promise<number>((r) => (resolveLate = r)));
    cancel();
    resolveLate(3);
    await Promise.resolve();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});

describe("chat request body", () => {
  it("keeps the transport fields and only the newest messages", () => {
    const messages = Array.from({ length: MAX_CHAT_MESSAGES + 5 }, (_, i) => message(`m${i}`));
    const { body } = chatRequest({ body: { extra: 1 }, id: "chat", messages, trigger: "submit-message", messageId: undefined });
    expect(body).toMatchObject({ extra: 1, id: "chat", trigger: "submit-message" });
    expect(body.messages).toEqual(messages.slice(-MAX_CHAT_MESSAGES));
    expect(chatRequest({ body: undefined, id: "c", messages: [], trigger: "t", messageId: "x" }).body).toMatchObject({ id: "c", messageId: "x" });
  });
});

describe("output key and wait line", () => {
  it("changes when the newest message gains a part, advances a state or grows text", () => {
    const start = outputKey([message("a", { type: "text", text: "he" })]);
    expect(outputKey([message("a", { type: "text", text: "hey" })])).not.toBe(start);
    expect(outputKey([message("a", { type: "text", text: "he" }, tool("view_cart", "input-available"))])).not.toBe(start);
    expect(outputKey([message("a", tool("view_cart", "input-available"))])).not.toBe(outputKey([message("a", tool("view_cart", "output-available"))]));
    expect(outputKey([message("a", { type: "step-start" })])).not.toBe(outputKey([message("a")]));
    expect(outputKey([])).toBe(outputKey([]));
  });

  it("shows the wait only while a turn runs and the output has not moved", () => {
    const wait = { seconds: 7, key: "k" };
    const line = waitLine(wait, "k", "streaming")!;
    expect(line).toContain(String(wait.seconds));
    expect(waitLine(wait, "k", "submitted")).toBe(line);
    expect(waitLine(wait, "k", "ready")).toBeUndefined();
    expect(waitLine(wait, "other", "streaming")).toBeUndefined();
    expect(waitLine(undefined, "k", "streaming")).toBeUndefined();
  });

  it("remembers a wait with the output as it is at that moment, and ignores other data", () => {
    let current: UIMessage[] = [message("a")];
    const set = vi.fn();
    const handler = onWaitData(() => current, set);
    handler({ type: "data-other", data: { seconds: 1 } });
    expect(set).not.toHaveBeenCalled();
    handler({ type: "data-wait", data: { seconds: 4 } });
    expect(set).toHaveBeenLastCalledWith({ seconds: 4, key: outputKey(current) });
    current = [message("a", { type: "text", text: "more" })];
    handler({ type: "data-wait", data: { seconds: 5 } });
    expect(set).toHaveBeenLastCalledWith({ seconds: 5, key: outputKey(current) });
  });
});

describe("which summary is waiting for a yes", () => {
  it("other finished tools neither answer nor replace a waiting summary", () => {
    const done = (name: string) => message(name, { ...tool(name, "output-available"), output: { structuredContent: {} } });
    expect(pendingPreviewIndex([done("preview_order"), done("view_cart"), done("search_restaurants")])).toBe(0);
  });
});
