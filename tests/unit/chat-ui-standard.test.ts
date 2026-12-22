import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const files = [
  "src/app/chat/page.tsx",
  ...readdirSync("src/components/chat")
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => join("src/components/chat", f)),
  "src/components/ui.tsx",
];
const source = files.map((f) => ({ f, text: readFileSync(f, "utf8") }));

function offenders(pattern: RegExp, also?: RegExp) {
  return source.flatMap(({ f, text }) => text.split("\n").flatMap((line, i) => (pattern.test(line) && (!also || also.test(line)) ? [`${f}:${i + 1}: ${line.trim().slice(0, 90)}`] : [])));
}

describe("chat meets the UI standard", () => {
  it("text is at least 16px: no text-xs, text-sm or text-[Npx] below 16", () => {
    expect(offenders(/\btext-(xs|sm)\b|text-\[(\d|1[0-5])(\.\d+)?px\]/)).toEqual([]);
  });
  it("no text uses stone-400, which is about 2.5:1 on white", () => {
    expect(offenders(/text-stone-(300|400)\b/)).toEqual([]);
  });
  it("focus rings are orange-700 or darker, not the 2.8:1 orange-500", () => {
    expect(offenders(/(outline|border|ring)-orange-(400|500)\b/, /focus/)).toEqual([]);
  });
  it("controls are 44px: no h-6 to h-10 or size-7 buttons", () => {
    expect(offenders(/\b(h|w|size)-(6|7|8|9|10)\b/, /button|Button|<select|<input/)).toEqual([]);
  });
  it("the message box has a visible label", () => {
    const page = source.find((s) => s.f.endsWith("chat/page.tsx"))!.text;
    expect(page).toMatch(/<label[^>]*htmlFor="chat-input"/);
    expect(page).not.toContain("sr-only");
  });
});
