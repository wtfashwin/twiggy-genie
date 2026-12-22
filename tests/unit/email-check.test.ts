import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DISPOSABLE_LIST_SHA256, DISPOSABLE_LIST_SOURCE } from "@/server/data/disposable-domains";
import { DISPOSABLE_DOMAIN_LIST } from "@/server/data/disposable-domains";
import { suggestEmailFix } from "@/core/email";
import { checkEmailDomain, setEmailResolver, isDisposableDomain, makeEmailChecker, type DnsResolver } from "@/server/services/email-check";

const OPTIONS = { timeoutMs: 50, cacheTtlMs: 1000, cacheMax: 3 };

function dnsError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** A resolver where each record type is a value to return or an error code to throw. */
function fake(r: { mx?: { exchange: string; priority: number }[] | string; a?: string[] | string; aaaa?: string[] | string }): DnsResolver & { calls: string[] } {
  const calls: string[] = [];
  const pick = <T>(name: string, v: T[] | string | undefined) =>
    async (): Promise<T[]> => {
      calls.push(name);
      if (typeof v === "string") throw dnsError(v);
      return v ?? Promise.reject(dnsError("ENODATA"));
    };
  return { resolveMx: pick("mx", r.mx), resolve4: pick("a", r.a), resolve6: pick("aaaa", r.aaaa), calls };
}

describe("disposable list", () => {
  it("is pinned to its source by sha256", () => {
    expect(DISPOSABLE_LIST_SOURCE).toMatch(/^https:\/\/github\.com\/disposable-email-domains\/disposable-email-domains @ [0-9a-f]{40} \(CC0-1\.0\)$/);
    expect(createHash("sha256").update(`${DISPOSABLE_DOMAIN_LIST.join("\n")}\n`).digest("hex")).toBe(DISPOSABLE_LIST_SHA256);
  });

  it("matches the domain and its parents, not look-alikes", () => {
    expect(isDisposableDomain("mailinator.com")).toBe(true);
    expect(isDisposableDomain("deep.sub.mailinator.com")).toBe(true);
    expect(isDisposableDomain("gmail.com")).toBe(false);
    expect(isDisposableDomain("xmailinator.org")).toBe(false);
    expect(isDisposableDomain("com")).toBe(false);
  });
});

describe("email domain check", () => {
  let now = 0;
  beforeEach(() => {
    now = 0;
  });
  const checker = (resolver: DnsResolver) => makeEmailChecker(resolver, () => now);

  it("accepts a domain with a mail server", async () => {
    expect(await checker(fake({ mx: [{ exchange: "mx.example.com", priority: 10 }] }))("example.com", OPTIONS)).toBe("ok");
  });

  it("accepts a domain with only an A or AAAA record (RFC 5321 5.1)", async () => {
    expect(await checker(fake({ a: ["192.0.2.1"] }))("a.example", OPTIONS)).toBe("ok");
    expect(await checker(fake({ aaaa: ["2001:db8::1"] }))("aaaa.example", OPTIONS)).toBe("ok");
  });

  it("rejects a null MX (RFC 7505), even with an A record", async () => {
    expect(await checker(fake({ mx: [{ exchange: "", priority: 0 }], a: ["192.0.2.1"] }))("nomail.example", OPTIONS)).toBe("no-mail");
    expect(await checker(fake({ mx: [{ exchange: ".", priority: 0 }] }))("nomail.example", OPTIONS)).toBe("no-mail");
  });

  it("rejects a domain that does not exist", async () => {
    const r = fake({ mx: "ENOTFOUND" });
    expect(await checker(r)("gone.example", OPTIONS)).toBe("no-mail");
    expect(r.calls).toEqual(["mx"]);
  });

  it("rejects a domain with no MX, A or AAAA", async () => {
    expect(await checker(fake({}))("empty.example", OPTIONS)).toBe("no-mail");
  });

  it("allows on timeout and does not cache", async () => {
    const slow: DnsResolver = { resolveMx: () => new Promise(() => undefined), resolve4: () => new Promise(() => undefined), resolve6: () => new Promise(() => undefined) };
    const check = checker(slow);
    expect(await check("slow.example", OPTIONS)).toBe("unknown");
    const spy = vi.fn(async () => [{ exchange: "mx", priority: 1 }]);
    const again = makeEmailChecker({ ...fake({}), resolveMx: spy }, () => now);
    expect(await again("slow.example", OPTIONS)).toBe("ok");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("allows on a DNS server error and does not cache", async () => {
    for (const code of ["ESERVFAIL", "EREFUSED", "ECONNREFUSED", "ETIMEOUT"]) {
      const r = fake({ mx: code });
      const check = checker(r);
      expect(await check("err.example", OPTIONS), code).toBe("unknown");
      await check("err.example", OPTIONS);
      expect(r.calls, code).toEqual(["mx", "mx"]);
    }
  });

  it("allows when the A lookup fails with a server error", async () => {
    expect(await checker(fake({ a: "ESERVFAIL" }))("half.example", OPTIONS)).toBe("unknown");
  });

  it("serves a repeat from the cache until the TTL ends", async () => {
    const r = fake({ mx: [{ exchange: "mx", priority: 1 }] });
    const check = checker(r);
    await check("c.example", OPTIONS);
    await check("c.example", OPTIONS);
    expect(r.calls).toEqual(["mx"]);
    now = OPTIONS.cacheTtlMs + 1;
    await check("c.example", OPTIONS);
    expect(r.calls).toEqual(["mx", "mx"]);
  });

  it("keeps at most cacheMax answers, dropping the oldest", async () => {
    const r = fake({ mx: [{ exchange: "mx", priority: 1 }] });
    const check = checker(r);
    for (const d of ["1.example", "2.example", "3.example", "4.example"]) await check(d, OPTIONS);
    expect(r.calls).toHaveLength(4);
    await check("4.example", OPTIONS);
    await check("3.example", OPTIONS);
    expect(r.calls).toHaveLength(4);
    await check("1.example", OPTIONS);
    expect(r.calls).toHaveLength(5);
  });
});

describe("checkEmailDomain", () => {
  afterEach(() => setEmailResolver());

  it("offers the fix when a typo domain is also on the disposable list", async () => {
    // DNS is never asked here, so the message must not claim the domain has no mail server.
    await expect(checkEmailDomain("sam@gmial.com")).rejects.toMatchObject({
      code: "INVALID_INPUT",
      message: "gmial.com looks like a typo. Did you mean sam@gmail.com?",
      details: { domain: "gmial.com", suggestion: "sam@gmail.com" },
    });
  });

  it("still says temporary inbox when there is no fix", async () => {
    const domain = DISPOSABLE_DOMAIN_LIST.find((d) => !suggestEmailFix(`a@${d}`))!;
    await expect(checkEmailDomain(`a@${domain}`)).rejects.toMatchObject({ message: expect.stringContaining("Temporary inboxes") });
  });

  it("suggests the fix when the domain has no mail server", async () => {
    setEmailResolver(fake({ mx: "ENOTFOUND" }));
    await expect(checkEmailDomain("sam@gmail.con")).rejects.toMatchObject({ details: { suggestion: "sam@gmail.com" } });
  });

  it("allows a domain with a mail server", async () => {
    setEmailResolver(fake({ mx: [{ exchange: "mx", priority: 1 }] }));
    await expect(checkEmailDomain("sam@ok.example")).resolves.toBeUndefined();
  });
});
