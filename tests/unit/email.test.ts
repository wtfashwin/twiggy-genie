import { describe, expect, it } from "vitest";

import { isValidEmailSyntax, KNOWN_EMAIL_PROVIDERS, normalizeEmail, suggestEmailFix } from "@/core/email";

describe("email syntax", () => {
  it("trims and lower-cases", () => {
    expect(normalizeEmail("  A.B@Gmail.COM ")).toBe("a.b@gmail.com");
  });

  it("accepts ordinary addresses", () => {
    for (const ok of ["a@b.co", "first.last+tag@mail.example.com", "o'brien@example.in", "x@xn--bcher-kva.example"]) expect(isValidEmailSyntax(ok), ok).toBe(true);
  });

  it("enforces the RFC 5321 length limits", () => {
    const domain = "example.com";
    expect(isValidEmailSyntax(`${"a".repeat(64)}@${domain}`)).toBe(true);
    expect(isValidEmailSyntax(`${"a".repeat(65)}@${domain}`)).toBe(false);
    const l63 = "b".repeat(63);
    const at254 = `a@${l63}.${l63}.${l63}.${"d".repeat(60)}`;
    expect(at254).toHaveLength(254);
    expect(isValidEmailSyntax(at254)).toBe(true);
    expect(isValidEmailSyntax(`a@${l63}.${l63}.${l63}.${"d".repeat(61)}`)).toBe(false); // 255 characters
    expect(isValidEmailSyntax(`a@${l63}x.com`)).toBe(false); // 64-character label
  });

  it("rejects bad shapes", () => {
    const bad = ["", "a", "a@b", "@b.com", "a@", "a b@c.com", "a@@b.com", ".a@b.com", "a.@b.com", "a..b@c.com", "a@-b.com", "a@b-.com", "a@b..com", "a@b.c", "a@b.123", "a@[127.0.0.1]", "a@127.0.0.1", "é@b.com", "a@b.com."];
    for (const email of bad) expect(isValidEmailSyntax(email), email).toBe(false);
  });
});

describe("suggestEmailFix", () => {
  it("does not nag on real domains that sit two edits from a short provider", () => {
    for (const d of ["email.com", "aim.com", "mail.co"]) expect(suggestEmailFix(`a@${d}`), d).toBeUndefined();
  });

  it("fixes typos in known providers", () => {
    expect(suggestEmailFix("sam@gmial.com")).toBe("sam@gmail.com");
    expect(suggestEmailFix("sam@gmail.con")).toBe("sam@gmail.com");
    expect(suggestEmailFix("sam@yaho.co.in")).toBe("sam@yahoo.co.in");
    expect(suggestEmailFix("sam@gmail.cmo")).toBe("sam@gmail.com");
    expect(suggestEmailFix("sam@gmail.om")).toBe("sam@gmail.com");
    expect(suggestEmailFix("sam@yahoo.comm")).toBe("sam@yahoo.com");
    expect(suggestEmailFix("Sam@GMIAL.COM")).toBe("sam@gmail.com");
  });

  it("does not flag known providers or unrelated domains", () => {
    for (const d of KNOWN_EMAIL_PROVIDERS) expect(suggestEmailFix(`a@${d}`), d).toBeUndefined();
    for (const d of ["mail.com", "ymail.com", "rediffmail.com", "mycompany.in", "school.edu", "no-such-provider.org"]) expect(suggestEmailFix(`a@${d}`), d).toBeUndefined();
  });

  it("returns nothing for text that is not an address", () => {
    expect(suggestEmailFix("nope")).toBeUndefined();
  });
});
