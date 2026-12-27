import { afterEach, describe, expect, it, vi } from "vitest";

import { assertNotBot, setBotChecker } from "@/server/services/bot-check";

const botId = vi.hoisted(() => ({ checkBotId: vi.fn() }));
vi.mock("botid/server", () => botId);

afterEach(() => {
  setBotChecker();
  botId.checkBotId.mockReset();
  vi.restoreAllMocks();
});

describe("the BotID check used when no test checker is installed", () => {
  it("lets a visitor BotID calls a person through", async () => {
    botId.checkBotId.mockResolvedValue({ isBot: false });
    await expect(assertNotBot({ enabled: true })).resolves.toBeUndefined();
    expect(botId.checkBotId).toHaveBeenCalledTimes(1);
  });

  it("refuses a visitor BotID calls a bot", async () => {
    botId.checkBotId.mockResolvedValue({ isBot: true });
    await expect(assertNotBot({ enabled: true })).rejects.toMatchObject({ code: "BOT_DETECTED" });
  });

  it("goes back to BotID after a test checker is removed", async () => {
    setBotChecker(async () => ({ isBot: true }));
    botId.checkBotId.mockResolvedValue({ isBot: false });
    await expect(assertNotBot({ enabled: true })).rejects.toMatchObject({ code: "BOT_DETECTED" });
    setBotChecker();
    await expect(assertNotBot({ enabled: true })).resolves.toBeUndefined();
  });

  it("does not ask BotID when the check is off", async () => {
    await assertNotBot({ enabled: false });
    expect(botId.checkBotId).not.toHaveBeenCalled();
  });
});

describe("a BotID outage", () => {
  it("lets the request through and logs the reason when it fails with an error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reason = "BotID unreachable";
    await expect(assertNotBot({ enabled: true, check: async () => { throw new Error(reason); } })).resolves.toBeUndefined();
    expect(JSON.stringify(warn.mock.calls)).toContain(reason);
  });

  it("lets the request through and logs no detail when it fails with something that is not an error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const secret = "token=abc123";
    await expect(assertNotBot({ enabled: true, check: async () => Promise.reject(secret) })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
  });
});
