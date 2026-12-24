import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { endsWithQuestion } from "@/core/question";
import { askedInText, awaitsYesFor, clarificationsUsed, asksConfirmInText } from "@/server/agent/state";

let seq = 0;
const assistant = (...parts: object[]): UIMessage => ({ id: `a${++seq}`, role: "assistant", parts }) as UIMessage;
const said = (text: string) => ({ type: "text", text });
const tool = (toolName: string, output: Record<string, unknown> = {}, input: Record<string, unknown> = {}, byApp = false) => ({
  type: "dynamic-tool",
  toolName,
  toolCallId: `${byApp ? "code-" : "call-"}${++seq}`,
  state: "output-available",
  input,
  output: { structuredContent: output, isError: false },
});
const preview = () => tool("preview_order", { confirmation_id: "cnf_1", total_inr: 300 });
const asked = (...messages: UIMessage[]) => clarificationsUsed(messages);

describe("a clarifying question in plain text", () => {
  it("counts as the one question Genie may ask", () => {
    expect(asked(assistant(tool("search_restaurants"), said("Here are three tasty picks. Which would you like? (Select 1, 2, or 3)")))).toBe(1);
  });

  it.each(["आप क्या खाना चाहेंगे?", "ماذا تريد أن تأكل؟", "何を食べたいですか？", "Which one?\nSelect 1, 2 or 3?", 'Do you mean the "paneer"?', "Spicy or mild? 🌶️"])("counts %j", (text) => {
    expect(asked(assistant(said(text)))).toBe(1);
  });

  it.each(["Going with a thali.", "Is it spicy? It is mild.", "Added. Anything else? Not needed, it is done."])("does not count %j", (text) => {
    expect(asked(assistant(said(text)))).toBe(0);
  });

  it("counts a recommendation that ends in a question, the accepted cost", () => {
    expect(asked(assistant(said("Want me to add it?")))).toBe(1);
  });

  it("counts a message that ends in ask_user once", () => {
    expect(asked(assistant(said("Which one?"), tool("ask_user", {}, { question: "Which one?" })))).toBe(1);
  });

  it("counts the text question and an ask_user in separate messages twice", () => {
    expect(asked(assistant(said("Which one?")), assistant(tool("ask_user")))).toBe(2);
  });

  it("starts again after an order is placed", () => {
    expect(asked(assistant(said("Which one?")), assistant(tool("place_order", { status: "PLACED" }, {}, true)))).toBe(0);
  });
});

describe("a question in text leaves the confirmation gate alone", () => {
  it("does not count a summary with a trailing question, and the yes still answers it", () => {
    const message = assistant(preview(), said("Shall I place it?"));
    expect(askedInText(message)).toBe(false);
    expect(asked(message)).toBe(0);
    expect(awaitsYesFor([message], "cnf_1")).toBe(true);
  });

  it("does not count a typed confirmation request, and a yes still restates it", () => {
    const message = assistant(said('Please confirm: 1 biryani, ₹300. Reply "yes" to place the order?'));
    expect(askedInText(message)).toBe(false);
    expect(asked(message)).toBe(0);
    expect(asksConfirmInText([message])).toBe(true);
  });

  it("does not count a summary written in another script", () => {
    expect(asked(assistant(preview(), said("क्या मैं ऑर्डर कर दूँ?")))).toBe(0);
  });

  it("does not count the caution the app writes with a preview", () => {
    expect(asked(assistant(tool("preview_order", { confirmation_id: "cnf_1" }, {}, true), said("Note: I cannot check for sesame. Place it?")))).toBe(0);
  });
});

describe("endsWithQuestion", () => {
  it.each(["Which?", "Which? (pick one)", "Which? [1-3]", '"Which?"', "Hmm.\nWhich one?", "Which one? 👍", "**Which would you like?**", "_Which one?_", "Want it? 👍🏽", "Which? (Select 1, 2, or 3).", "Which one?\n- A\n- B\n- C", "Which one?\n\n1. A\n2. B\n3. C", "Which one? Reply 1 or 2.", "Which one?\n• A\n• B\nReply with a number."])("accepts %j", (text) => {
    expect(endsWithQuestion(text)).toBe(true);
  });

  it.each(["", "Done.", "Which? Done.", "(maybe?) Done", "A.\nB?\nC.\nD.", "Options:\n- A\n- B", "Done. Reply 1 or 2."])("rejects %j", (text) => {
    expect(endsWithQuestion(text)).toBe(false);
  });
});
