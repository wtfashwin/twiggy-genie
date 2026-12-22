import { afterEach, describe, expect, it, vi } from "vitest";

import { resetConfig } from "@/server/config";
import { clientIp, MAX_BODY_BYTES, readJson } from "@/server/http";
import { errorResponse } from "@/server/http";
import nextConfig from "../../next.config";

const spoofed = () =>
  new Request("http://x/", { headers: { "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2, 3.3.3.3", "x-vercel-forwarded-for": "4.4.4.4" } });

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
});

describe("clientIp", () => {
  it("ignores client-set headers by default", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("TRUST_PROXY", "");
    expect(clientIp(spoofed())).toBe("local");
  });

  it("reads x-real-ip, then the proxy-appended end of x-forwarded-for, when TRUST_PROXY=1", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("TRUST_PROXY", "1");
    expect(clientIp(spoofed())).toBe("1.1.1.1");
    expect(clientIp(new Request("http://x/", { headers: { "x-forwarded-for": "9.9.9.9, 3.3.3.3" } }))).toBe("3.3.3.3");
    expect(clientIp(new Request("http://x/"))).toBe("local");
  });

  it("trusts only x-vercel-forwarded-for on Vercel", () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("TRUST_PROXY", "1");
    expect(clientIp(spoofed())).toBe("4.4.4.4");
    expect(clientIp(new Request("http://x/", { headers: { "x-real-ip": "1.1.1.1" } }))).toBe("local");
  });
});

describe("readJson", () => {
  const post = (body: BodyInit, headers: Record<string, string> = {}) => new Request("http://x/", { method: "POST", body, headers });

  it("parses a normal body and rejects bad JSON", async () => {
    expect(await readJson(post('{"a":1}'))).toEqual({ a: 1 });
    await expect(readJson(post("nope"))).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(readJson(post(""))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("returns 413 for a declared oversize body", async () => {
    const res = errorResponse(await readJson(post("{}", { "content-length": String(MAX_BODY_BYTES + 1) })).catch((e: unknown) => e));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("stops a chunked body that grows past the cap", async () => {
    const chunk = new Uint8Array(MAX_BODY_BYTES / 4).fill(32);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
      },
    });
    await expect(readJson(new Request("http://x/", { method: "POST", body, duplex: "half" } as RequestInit))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(pulled).toBeLessThan(10);
  });
});

describe("next.config headers", () => {
  it("sends HSTS on every path", async () => {
    const rules = await nextConfig.headers!();
    expect(rules[0]!.headers).toContainEqual({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" });
  });
});

describe("security headers", () => {
  it("lets our own pages use geolocation for the 'Use my current location' button, and nobody else", async () => {
    const [rule] = await nextConfig.headers!();
    const policy = rule!.headers.find((h) => h.key === "Permissions-Policy")!.value;
    expect(policy).toBe("camera=(), geolocation=(self), microphone=(self)");
  });
});
