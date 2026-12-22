import { afterEach, describe, expect, it } from "vitest";

import { loadConfig, resetConfig } from "@/server/config";
import { originFromHeaders } from "@/server/public-site";

const h = new Headers({ host: "real.example", "x-forwarded-host": "spoof.example", "x-forwarded-proto": "http" });
const set = (env: Record<string, string>) => {
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  resetConfig();
};

afterEach(() => {
  for (const k of ["TRUST_PROXY", "VERCEL", "PUBLIC_URL", "DATABASE_URL"]) delete process.env[k];
  resetConfig();
});

describe("originFromHeaders", () => {
  it("1. PUBLIC_URL wins over every header", () => {
    set({ PUBLIC_URL: "https://twiggy.example", TRUST_PROXY: "1" });
    expect(originFromHeaders(h)).toBe("https://twiggy.example");
  });
  it("1. PUBLIC_URL may be plain http, and a trailing slash is fine", () => {
    set({ PUBLIC_URL: "http://app:3000/" });
    expect(originFromHeaders(new Headers({ host: "x.example" }))).toBe("http://app:3000");
  });
  it("1. PUBLIC_URL with a path, a query or a bad scheme stops the boot", () => {
    for (const bad of ["https://a.example/docs", "https://a.example/?q=1", "ftp://a.example", "not a url"]) {
      expect(() => loadConfig({ PUBLIC_URL: bad })).toThrow(/PUBLIC_URL/);
    }
  });
  it("2. on Vercel the forwarded host and scheme are trusted without TRUST_PROXY", () => {
    set({ VERCEL: "1", DATABASE_URL: "postgres://u@db.example/d" });
    expect(originFromHeaders(h)).toBe("http://spoof.example");
  });
  it("2. on Vercel a missing forwarded scheme falls back to the host rule", () => {
    set({ VERCEL: "1", DATABASE_URL: "postgres://u@db.example/d" });
    expect(originFromHeaders(new Headers({ host: "a.example", "x-forwarded-host": "b.example" }))).toBe("https://b.example");
  });
  it("3. elsewhere forwarded headers count only with TRUST_PROXY=1", () => {
    expect(originFromHeaders(h)).toBe("https://real.example");
    set({ TRUST_PROXY: "1" });
    expect(originFromHeaders(h)).toBe("http://spoof.example");
  });
  it("4. the Host header gives http for loopback hosts", () => {
    for (const host of ["localhost:3372", "127.0.0.1:3000", "[::1]:3000", "localhost"]) {
      expect(originFromHeaders(new Headers({ host }))).toBe(`http://${host}`);
    }
  });
  it("4. the Host header gives https for any other host", () => {
    expect(originFromHeaders(new Headers({ host: "real.example" }))).toBe("https://real.example");
    expect(originFromHeaders(new Headers({ host: "localhost.evil.example" }))).toBe("https://localhost.evil.example");
  });
  it("uses the request URL when there is no host header", () => {
    expect(originFromHeaders(new Headers(), "http://localhost:3372/llms.txt")).toBe("http://localhost:3372");
  });
});
