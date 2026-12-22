import { afterEach, describe, expect, it, vi } from "vitest";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/core/constants";
import { clearedSessionCookie, LoginInput, readCookie, SignupInput, sessionCookie } from "@/server/services/auth";

afterEach(() => vi.unstubAllEnvs());

const attrs = (cookie: string) => cookie.split("; ").slice(1).filter((a) => !a.startsWith("Max-Age"));

describe("session cookies", () => {
  it("carry Secure in production, on the set and the cleared cookie alike", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(sessionCookie("ses_x")).toContain("; Secure");
    expect(clearedSessionCookie()).toContain("; Secure");
  });

  it("omit Secure outside production so http://localhost works", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(sessionCookie("ses_x")).not.toContain("Secure");
    expect(clearedSessionCookie()).not.toContain("Secure");
  });

  it("use the same attributes when set and cleared, or the browser keeps the old cookie", () => {
    for (const env of ["production", "development"]) {
      vi.stubEnv("NODE_ENV", env);
      expect(attrs(clearedSessionCookie())).toEqual(attrs(sessionCookie("ses_x")));
      expect(clearedSessionCookie()).toContain("Max-Age=0");
    }
  });
});

describe("password limits", () => {
  it("are 8 and 200, in one place", () => {
    expect([PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH]).toEqual([8, 200]);
  });

  it("apply to signup and login from those constants", () => {
    const signup = (password: string) => SignupInput.safeParse({ email: "a@b.co", password, profile: { diet: "veg", city: "Pune" } }).success;
    expect(signup("x".repeat(PASSWORD_MIN_LENGTH - 1))).toBe(false);
    expect(signup("x".repeat(PASSWORD_MIN_LENGTH))).toBe(true);
    expect(signup("x".repeat(PASSWORD_MAX_LENGTH))).toBe(true);
    expect(signup("x".repeat(PASSWORD_MAX_LENGTH + 1))).toBe(false);
    expect(LoginInput.safeParse({ email: "a@b.co", password: "x".repeat(PASSWORD_MAX_LENGTH + 1) }).success).toBe(false);
  });
});

describe("readCookie", () => {
  it("reads a value and returns undefined, not a throw, for a broken percent-escape", () => {
    const withCookie = (c: string) => new Request("http://twiggy.test/", { headers: { cookie: c } });
    expect(readCookie(withCookie("a=1; twiggy_session=ses%5Fx"), "twiggy_session")).toBe("ses_x");
    expect(readCookie(withCookie("twiggy_session=%E0%A4%A"), "twiggy_session")).toBeUndefined();
  });
});
