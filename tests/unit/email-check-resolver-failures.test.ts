import { describe, expect, it } from "vitest";

import { makeEmailChecker, type DnsResolver } from "@/server/services/email-check";

const OPTIONS = { timeoutMs: 1_000, cacheTtlMs: 60_000, cacheMax: 10 };
const domain = "example.test";

function resolver(over: Partial<DnsResolver>): DnsResolver & { lookups: () => number } {
  let lookups = 0;
  const counted = <T>(fn: (name: string) => Promise<T>) => (name: string) => {
    lookups++;
    return fn(name);
  };
  return {
    resolveMx: counted(over.resolveMx ?? (async () => [])),
    resolve4: counted(over.resolve4 ?? (async () => [])),
    resolve6: counted(over.resolve6 ?? (async () => [])),
    lookups: () => lookups,
  } as DnsResolver & { lookups: () => number };
}

describe("a domain that cannot receive mail", () => {
  it("is answered from the cache the second time", async () => {
    const dns = resolver({ resolveMx: async () => Promise.reject(Object.assign(new Error("gone"), { code: "ENOTFOUND" })) });
    const check = makeEmailChecker(dns);
    expect(await check(domain, OPTIONS)).toBe("no-mail");
    const after = dns.lookups();
    expect(await check(domain, OPTIONS)).toBe("no-mail");
    expect(dns.lookups()).toBe(after);
  });
});

describe("failures that are not a clear answer", () => {
  it.each([
    ["undefined", undefined],
    ["a plain string", "network down"],
    ["an object with no code", {}],
  ])("count as unknown when the resolver fails with %s, and are not remembered", async (_label, reason) => {
    const dns = resolver({ resolveMx: () => Promise.reject(reason) });
    const check = makeEmailChecker(dns);
    expect(await check(domain, OPTIONS)).toBe("unknown");
    const after = dns.lookups();
    expect(await check(domain, OPTIONS)).toBe("unknown");
    expect(dns.lookups()).toBeGreaterThan(after);
  });

  it("surface as an error, not as 'unknown', when the resolver breaks its contract", async () => {
    const dns = resolver({ resolveMx: async () => undefined as never });
    await expect(makeEmailChecker(dns)(domain, OPTIONS)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("a checker with caching turned off", () => {
  it("asks the resolver again on every call", async () => {
    const dns = resolver({ resolveMx: async () => [{ exchange: "mx.example.test", priority: 10 }] });
    const check = makeEmailChecker(dns);
    const off = { ...OPTIONS, cacheTtlMs: 0 };
    expect(await check(domain, off)).toBe("ok");
    const after = dns.lookups();
    expect(await check(domain, off)).toBe("ok");
    expect(dns.lookups()).toBeGreaterThan(after);
  });
});
