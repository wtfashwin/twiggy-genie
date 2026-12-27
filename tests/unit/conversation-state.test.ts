import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { askedInText, asksConfirmInText, lastUserText, offeredChoices } from "@/server/agent/state";

const message = (role: UIMessage["role"], parts: unknown[], id = "m"): UIMessage => ({ id, role, parts: parts as UIMessage["parts"] });

describe("lastUserText", () => {
  it("is empty when the user has said nothing", () => {
    expect(lastUserText([])).toBe("");
    expect(lastUserText([message("assistant", [{ type: "text", text: "hello" }])])).toBe("");
  });

  it("joins the text parts of the newest user message and skips other parts", () => {
    const words = ["one", "two"];
    const text = lastUserText([
      message("user", [{ type: "text", text: "older" }], "a"),
      message("user", [{ type: "text", text: words[0] }, { type: "step-start" }, { type: "text", text: words[1] }], "b"),
    ]);
    expect(text).toBe(words.join(" "));
  });

  it("treats a text part without text as empty", () => {
    expect(lastUserText([message("user", [{ type: "text" }, { type: "text", text: "kept" }])])).toBe("kept");
  });
});

describe("asking in plain text", () => {
  it("does not read a confirm request from a message with a part that has no text", () => {
    const parts = [{ type: "text" }, { type: "step-start" }];
    expect(asksConfirmInText([message("assistant", parts)])).toBe(false);
  });

  it("does not count a text part with no text as a question", () => {
    expect(askedInText(message("assistant", [{ type: "text" }]))).toBe(false);
  });

  it("counts a message that ends on a question as one asked in text", () => {
    expect(askedInText(message("assistant", [{ type: "text", text: "Which one do you want?" }]))).toBe(true);
    expect(askedInText(message("assistant", [{ type: "text", text: "Here you go." }]))).toBe(false);
  });
});

describe("offeredChoices", () => {
  it("ignores choices that do not match the expected shape", () => {
    expect(offeredChoices([message("assistant", [{ type: "data-alternatives", data: { nonsense: true } }])])).toBeUndefined();
  });

  it("is undefined when the assistant offered nothing", () => {
    expect(offeredChoices([message("assistant", [{ type: "text", text: "hi" }])])).toBeUndefined();
    expect(offeredChoices([])).toBeUndefined();
  });
});
