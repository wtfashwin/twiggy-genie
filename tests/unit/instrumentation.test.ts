import { afterEach, describe, expect, it, vi } from "vitest";

import { resetConfig } from "@/server/config";

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
  vi.resetModules();
});

const BROKEN_SETTING = "RATE_LIMIT_ADMIN_IP";

describe("register", () => {
  it("stops a server instance from starting when a setting is invalid, naming the variable", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv(BROKEN_SETTING, "not a limit");
    resetConfig();
    const { register } = await import("@/instrumentation");
    await expect(register()).rejects.toThrow(BROKEN_SETTING);
  });

  it("starts normally when the settings are valid", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    resetConfig();
    const { register } = await import("@/instrumentation");
    await expect(register()).resolves.toBeUndefined();
  });

  it("does not read settings in a runtime that is not Node", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    vi.stubEnv(BROKEN_SETTING, "not a limit");
    resetConfig();
    const { register } = await import("@/instrumentation");
    await expect(register()).resolves.toBeUndefined();
  });
});

describe("browser bot protection", () => {
  it("protects exactly the routes that exist and take a POST", async () => {
    const initBotId = vi.fn();
    vi.doMock("botid/client/core", () => ({ initBotId }));
    await import("@/instrumentation-client");
    expect(initBotId).toHaveBeenCalledTimes(1);
    const { protect } = initBotId.mock.calls[0]![0] as { protect: { path: string; method: string }[] };
    expect(protect.length).toBeGreaterThan(0);
    for (const { path, method } of protect) {
      const route = (await import(/* @vite-ignore */ `@/app${path}/route`)) as Record<string, unknown>;
      expect(typeof route[method]).toBe("function");
    }
    vi.doUnmock("botid/client/core");
  });
});
