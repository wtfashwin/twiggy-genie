import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));

import { MAX_BODY_BYTES } from "@/server/http";
import { OPTIONS, POST } from "@/app/mcp/route";

describe("/mcp route", () => {
  it("rejects a declared oversize body with 413 before reading it", async () => {
    const res = await POST(new Request("http://x/mcp", { method: "POST", headers: { "content-length": String(MAX_BODY_BYTES + 1) }, body: "{}" }));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("exposes retry-after to browsers", () => {
    expect(OPTIONS().headers.get("access-control-expose-headers")).toContain("retry-after");
  });
});
