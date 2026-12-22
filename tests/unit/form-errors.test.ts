import { describe, expect, it } from "vitest";

import { ApiError } from "@/components/api";
import { EMAIL_HELP, formProblem } from "@/components/form-errors";

const invalid = (message: string) => new ApiError(message, "INVALID_INPUT", 400);

describe("formProblem", () => {
  it("says what to do about a bad email, without the field name", () => {
    expect(formProblem(invalid("email: Invalid email address"), "x")).toBe(EMAIL_HELP);
    expect(formProblem(invalid("email: Invalid email address; password: Use at least 10 characters"), "x")).toBe(EMAIL_HELP);
  });
  it("drops the field name from other problems", () => {
    expect(formProblem(invalid("password: Use at least 10 characters"), "x")).toBe("Use at least 10 characters.");
  });
  it("leaves a message that has no field name alone", () => {
    expect(formProblem(invalid("An account with this email already exists. Log in instead."), "x")).toBe("An account with this email already exists. Log in instead.");
  });
  it("keeps a closing question mark and adds no second mark", () => {
    expect(formProblem(invalid("gmial.com looks like a typo. Did you mean kid@gmail.com?"), "x")).toBe("gmial.com looks like a typo. Did you mean kid@gmail.com?");
  });
  it("shows other errors as sent and non-errors as the fallback", () => {
    expect(formProblem(new ApiError("Too many sign-up attempts for this email. Try again later.", "RATE_LIMITED", 429), "x")).toBe("Too many sign-up attempts for this email. Try again later.");
    expect(formProblem("boom", "fallback")).toBe("fallback");
  });
});

import { holdForEmailFix } from "@/components/form-errors";

describe("profile save errors", () => {
  it("drops the field name from an address problem", () => {
    expect(formProblem(invalid("address_line: Use 120 characters or fewer"), "x")).toBe("Use 120 characters or fewer.");
  });
});

describe("holdForEmailFix", () => {
  it("holds the first submit of a likely typo and offers the fix", () => {
    expect(holdForEmailFix("kid@gmial.com", undefined)).toBe("kid@gmail.com");
  });
  it("lets the second submit through, and a fine address at once", () => {
    expect(holdForEmailFix("kid@gmial.com", "kid@gmail.com")).toBeUndefined();
    expect(holdForEmailFix("kid@gmail.com", undefined)).toBeUndefined();
  });
});
