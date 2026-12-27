import { describe, expect, it } from "vitest";

import { ApiError } from "@/components/api";
import { formProblem } from "@/components/form-errors";
import { joinedLine, joinProblem } from "@/components/group-join";
import { group } from "./support/fixtures";

const codes = ["GROUP_NOT_FOUND", "GROUP_FULL", "ALREADY_IN_GROUP"];

describe("why joining a group did not work", () => {
  it("gives each known refusal its own plain sentence", () => {
    const messages = codes.map((code) => joinProblem(new ApiError("server text", code, 409)));
    expect(new Set(messages).size).toBe(codes.length);
    for (const m of messages) expect(m).not.toBe("server text");
  });

  it("passes on the server's own words for any other refusal", () => {
    const text = "Something specific happened";
    expect(joinProblem(new ApiError(text, "OTHER", 400))).toBe(text);
  });

  it("blames the connection when the failure is not from the server", () => {
    const text = joinProblem(new TypeError("fetch failed"));
    expect(text).not.toContain("fetch failed");
    expect(text.length).toBeGreaterThan(0);
  });
});

describe("why a form was rejected", () => {
  it("uses the fallback when an error has no message of its own", () => {
    const fallback = "Try again later.";
    expect(formProblem(new Error(""), fallback)).toBe(fallback);
    expect(formProblem(new Error("Real reason"), fallback)).toBe("Real reason");
  });
});

describe("the line shown after joining", () => {
  const member = (name: string, role: "host" | "member") => ({ name, role, item_count: 0, is_you: false });

  it("names the host and counts the people", () => {
    const g = group({ members: [member("Hema", "host"), member("Asha", "member"), member("Ravi", "member")] });
    const line = joinedLine(g);
    expect(line).toContain("Hema");
    expect(line).toContain(String(g.members.length));
  });

  it("uses a different word for one person than for several", () => {
    const word = (n: number) => joinedLine(group({ members: Array.from({ length: n }, (_, i) => member(`P${i}`, i === 0 ? "host" : "member")) })).match(/(\d+) (\w+)\.$/)![2];
    expect(word(1)).not.toBe(word(2));
    expect(word(2)).toBe(word(3));
  });

  it("still reads well when no member is marked host", () => {
    const line = joinedLine(group({ members: [member("Asha", "member")] }));
    expect(line).not.toContain("undefined");
    expect(line).not.toContain("Asha");
  });
});
