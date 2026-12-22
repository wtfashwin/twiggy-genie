import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "@/server/config";
import { DomainError, HTTP_STATUS } from "@/server/errors";
import { assertNotBot, setBotChecker } from "@/server/services/bot-check";

afterEach(() => setBotChecker());

const checker = (isBot: boolean) => vi.fn(async () => ({ isBot }));
const refusal = { code: "BOT_DETECTED", message: "We could not confirm you are a person. Reload the page and try again." };

describe("BOT_CHECK setting", () => {
  it("auto turns the check on only when VERCEL is 1", () => {
    expect(loadConfig({}).botCheck).toBe(false);
    expect(loadConfig({ BOT_CHECK: "auto" }).botCheck).toBe(false);
    expect(loadConfig({ BOT_CHECK: "auto", VERCEL: "1", DATABASE_URL: "postgres://u:p@h/db" }).botCheck).toBe(true);
  });

  it("on and off ignore VERCEL, and a bad value stops the boot", () => {
    expect(loadConfig({ BOT_CHECK: "on" }).botCheck).toBe(true);
    expect(loadConfig({ BOT_CHECK: "off", VERCEL: "1", DATABASE_URL: "postgres://u:p@h/db" }).botCheck).toBe(false);
    expect(() => loadConfig({ BOT_CHECK: "maybe" })).toThrow(/BOT_CHECK/);
  });
});

describe("assertNotBot", () => {
  it("refuses a bot with BOT_DETECTED, 403 and the plain message", async () => {
    const check = checker(true);
    const error = await assertNotBot({ enabled: true, check }).catch((e) => e);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.toJSON()).toEqual(refusal);
    expect(HTTP_STATUS.BOT_DETECTED).toBe(403);
  });

  it("lets a person through", async () => {
    const check = checker(false);
    await expect(assertNotBot({ enabled: true, check })).resolves.toBeUndefined();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("never calls the checker when the check is off", async () => {
    const check = checker(true);
    await expect(assertNotBot({ enabled: false, check })).resolves.toBeUndefined();
    expect(check).not.toHaveBeenCalled();
  });

  it("lets the request through when the checker throws", async () => {
    const check = vi.fn(async () => {
      throw new Error("BotID unreachable");
    });
    await expect(assertNotBot({ enabled: true, check })).resolves.toBeUndefined();
    expect(check).toHaveBeenCalledTimes(1);
  });
});
