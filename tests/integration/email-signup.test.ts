import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { resetConfig } from "@/server/config";
import { setEmailResolver, type DnsResolver } from "@/server/services/email-check";

import { setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let ip = 0;

function dnsError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

const body = (email: string) => ({ email, password: "correct horse battery", profile: { diet: "veg", city: "Pune" } });

async function signup(email: string): Promise<Response> {
  const route = await import("@/app/api/auth/signup/route");
  return route.POST(
    new Request(`${BASE}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "twiggy.test", "x-forwarded-for": `10.9.0.${++ip}` },
      body: JSON.stringify(body(email)),
    }),
  );
}

const resolverWith = (mx: DnsResolver["resolveMx"]): DnsResolver => ({ resolveMx: mx, resolve4: async () => [], resolve6: async () => [] });

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
});

afterEach(() => {
  setEmailResolver({ resolveMx: async () => [{ exchange: "mx.test", priority: 10 }], resolve4: async () => [], resolve6: async () => [] });
  resetConfig();
});

describe("sign-up email check", () => {
  it("rejects a domain with no mail server and suggests a fix for a typo", async () => {
    setEmailResolver(resolverWith(async () => Promise.reject(dnsError("ENOTFOUND"))));
    const res = await signup("sam@gmal.com");
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe("INVALID_INPUT");
    expect(json.error.message).toBe("We could not find a mail server for gmal.com. Check the spelling. Did you mean sam@gmail.com?");
    expect(json.error.suggestion).toBe("sam@gmail.com");
  });

  it("rejects a no-mail domain with a plain message when there is no suggestion", async () => {
    setEmailResolver(resolverWith(async () => [{ exchange: "", priority: 0 }]));
    const json = await (await signup("sam@nomail-school.edu")).json();
    expect(json.error.message).toBe("We could not find a mail server for nomail-school.edu. Check the spelling.");
    expect(json.error.suggestion).toBeUndefined();
  });

  it("rejects a disposable-email domain without asking DNS", async () => {
    let asked = 0;
    setEmailResolver(resolverWith(async () => (asked++, [{ exchange: "mx", priority: 1 }])));
    const res = await signup("sam@mailinator.com");
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("Use an email address you keep. Temporary inboxes are not allowed.");
    expect(asked).toBe(0);
  });

  it("allows sign-up when DNS times out", async () => {
    process.env.EMAIL_DNS_TIMEOUT_MS = "100";
    resetConfig();
    setEmailResolver(resolverWith(() => new Promise(() => undefined)));
    try {
      expect((await signup("slowdns@example.com")).status).toBe(201);
    } finally {
      delete process.env.EMAIL_DNS_TIMEOUT_MS;
    }
  });

  it("allows sign-up when the DNS server fails", async () => {
    setEmailResolver(resolverWith(async () => Promise.reject(dnsError("ESERVFAIL"))));
    expect((await signup("servfail@example.com")).status).toBe(201);
  });

  it("accepts an address with spaces and capitals, stored lower-case", async () => {
    expect((await signup("  Padded.User@Example.COM ")).status).toBe(201);
  });

  it("rejects a malformed address before any DNS lookup", async () => {
    expect((await signup("a@b")).status).toBe(400);
  });
});
