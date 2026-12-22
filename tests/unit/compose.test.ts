import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("compose.yaml", () => {
  it("sets PUBLIC_URL for the app so /llms.txt links use the plain-http Docker address", () => {
    const text = readFileSync("compose.yaml", "utf8");
    expect(text).toMatch(/^\s+PUBLIC_URL: \$\{PUBLIC_URL:-http:\/\/localhost:\$\{TWIGGY_APP_PORT:-3200\}\}$/m);
  });
});
