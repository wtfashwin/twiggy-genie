import { describe, expect, it } from "vitest";

import { isAffirmation } from "@/server/agent/affirm";

describe("isAffirmation", () => {
  it.each([
    "yes", "Yes!", "YES PLEASE", "yep", "yeah go ahead", "ok", "okay, place it", "confirm", "Confirmed.", "sure",
    "place the order", "go ahead", "yes place it now", "sounds good", "haan", "haan kar do", "theek hai", "ji haan",
    "bilkul", "chalo order kar do", "haan de do", "kar do", "kardo", "Haan, kar do!", "order kar do", "do it", "yes do it", "👍", "yesss", "ok thanks",
  ])("accepts %j", (text) => {
    expect(isAffirmation(text)).toBe(true);
  });

  it.each([
    "", "no", "nope", "not yet", "wait", "yes but make it two", "yes, and add a coke", "ok remove the paneer",
    "change it to biryani", "yes?", "is it spicy?", "cancel", "haan par less spicy", "nahi", "mat karo",
    "yes no", "something spicy under 300", "make it two", "swap the paneer", "what is the total", "👎",
    "yes ".repeat(30), "haan do", "Haan, do", "haan do.", "yes do", "do", "haan do kar do", "haan de do do",
  ])("rejects %j", (text) => {
    expect(isAffirmation(text)).toBe(false);
  });
});

describe("isAffirmation with the order total", () => {
  it.each(["Yes, I confirm the ₹2,058 order.", "yes ₹2058", "Yes, 2058 rupees is fine", "confirm Rs. 2,058", "I confirm the total"])("accepts %j for a ₹2,058 order", (text) => {
    expect(isAffirmation(text, 2058)).toBe(true);
  });

  it.each(["Yes, I confirm the ₹2,057 order.", "yes 2", "yes ₹2058 and 2 more", "yes 20580", "yes, make it ₹2,058"])("rejects %j for a ₹2,058 order", (text) => {
    expect(isAffirmation(text, 2058)).toBe(false);
  });

  it("reads no amount when the total is unknown", () => {
    expect(isAffirmation("yes ₹2058")).toBe(false);
  });
});

describe("isAffirmation in Devanagari (Hindi voice input)", () => {
  it.each(["हाँ", "हाँ कर दो", "ठीक है", "जी हाँ", "हाँ, ऑर्डर कर दो।", "करदो", "हाँ कर दीजिये", "हाँ दे दो"])("accepts %j", (text) => {
    expect(isAffirmation(text)).toBe(true);
  });

  it.each(["नहीं", "मत करो", "हाँ पर कम तीखा", "हाँ और एक पनीर", "क्या?", "पनीर बिरयानी", "हाँ दो", "हाँ, दो", "हाँ दो।", "दो"])("rejects %j", (text) => {
    expect(isAffirmation(text)).toBe(false);
  });
});

describe("isAffirmation with words it cannot read", () => {
  it.each(["yes нет", "ok 不要", "yes ਨਹੀਂ", "yes ٢", "ok ๒", "yes 👎", "ok ❌", "👍👎", "\uFE0F"])("rejects %j", (text) => {
    expect(isAffirmation(text)).toBe(false);
  });

  it.each(["yes 👍", "👍🏽", "✅ ok"])("accepts %j", (text) => {
    expect(isAffirmation(text)).toBe(true);
  });
});
