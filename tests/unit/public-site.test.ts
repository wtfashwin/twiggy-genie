import { afterEach, describe, expect, it } from "vitest";

import { resetConfig } from "@/server/config";
import { originFromHeaders } from "@/server/public-site";

const h = new Headers({ host: "real.example", "x-forwarded-host": "spoof.example", "x-forwarded-proto": "http" });

afterEach(() => {
  delete process.env.TRUST_PROXY;
  resetConfig();
});

describe("originFromHeaders", () => {
  it("ignores forwarded headers when no proxy is trusted, so a caller cannot choose the origin", () => {
    delete process.env.TRUST_PROXY;
    resetConfig();
    expect(originFromHeaders(h)).toBe("https://real.example");
  });
  it("reads forwarded headers behind a trusted proxy", () => {
    process.env.TRUST_PROXY = "1";
    resetConfig();
    expect(originFromHeaders(h)).toBe("http://spoof.example");
  });
});
