import { afterEach, describe, expect, it, vi } from "vitest";

const made: unknown[] = [];
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    constructor(options?: unknown) {
      made.push(options);
    }
  },
}));

import { getConfig } from "@/server/config";

describe("the system DNS resolver", () => {
  afterEach(() => {
    made.length = 0;
  });
  it("stops its own queries when the check gives up, and asks once", async () => {
    vi.resetModules(); // the test setup already loaded the module with the real resolver
    const { setEmailResolver } = await import("@/server/services/email-check");
    setEmailResolver();
    expect(made.at(-1)).toEqual({ timeout: getConfig().emailDns.timeoutMs, tries: 1 });
  });
});
