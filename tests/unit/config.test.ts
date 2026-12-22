import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DEFAULT_RULES } from "@/core/rules";
import { loadConfig, parseRateLimit, SETTINGS } from "@/server/config";

describe("config", () => {
  it("defaults to the brief's rules, and treats empty variables as unset", () => {
    const config = loadConfig({ HIGH_VALUE_THRESHOLD_INR: "", SIM_SECONDS_PER_MINUTE: "  " });
    expect(config.rules).toEqual(DEFAULT_RULES);
    expect(config.simSecondsPerMinute).toBe(6);
    expect(config.rateLimits.chatUser).toEqual({ limit: 40, windowMs: 600_000 });
    expect(config.genie.turnTimeoutMs).toBe(90_000);
    expect(config.database.statementTimeoutMs).toBe(15_000);
  });

  it("reads overrides", () => {
    const config = loadConfig({ HIGH_VALUE_THRESHOLD_INR: "1500", DELIVERY_RADIUS_KM: "8.5", RATE_LIMIT_MCP_TOKEN: "100/30s" });
    expect(config.rules.highValueThresholdInr).toBe(1500);
    expect(config.rules.deliveryRadiusKm).toBe(8.5);
    expect(config.rateLimits.mcpToken).toEqual({ limit: 100, windowMs: 30_000 });
  });

  it("rejects bad values and names every offending variable", () => {
    expect(() => loadConfig({ HIGH_VALUE_THRESHOLD_INR: "-5", RATE_LIMIT_CHAT_USER: "lots", EVAL_RUNNER_KEY: "short" })).toThrow(
      /HIGH_VALUE_THRESHOLD_INR[\s\S]*RATE_LIMIT_CHAT_USER[\s\S]*EVAL_RUNNER_KEY/,
    );
    // A turn limit under 10 s would cut off ordinary turns, and over 110 s the chat route's 120 s limit would cut it off first.
    expect(() => loadConfig({ GENIE_TURN_TIMEOUT_SECONDS: "5" })).toThrow(/GENIE_TURN_TIMEOUT_SECONDS/);
    expect(() => loadConfig({ GENIE_TURN_TIMEOUT_SECONDS: "115" })).toThrow(/GENIE_TURN_TIMEOUT_SECONDS/);
    // A statement limit under 1 s would cancel ordinary queries.
    expect(() => loadConfig({ DATABASE_STATEMENT_TIMEOUT_MS: "1" })).toThrow(/DATABASE_STATEMENT_TIMEOUT_MS/);
  });

  it("validates GENIE_FALLBACK_MODELS as provider:model ids", () => {
    expect(() => loadConfig({ GENIE_FALLBACK_MODELS: "groq:openai/gpt-oss-20b, groq:qwen/qwen3.8-27b" })).not.toThrow();
    expect(() => loadConfig({ GENIE_FALLBACK_MODELS: "groq:openai/gpt-oss-20b,gpt-oss" })).toThrow(/got "gpt-oss"[\s\S]*GENIE_FALLBACK_MODELS/);
    expect(() => loadConfig({ GENIE_FALLBACK_MODELS: "mystery:model" })).toThrow(/GENIE_FALLBACK_MODELS/);
  });

  it.each([
    ["40/10m", { limit: 40, windowMs: 600_000 }],
    ["1500 / 1h", { limit: 1500, windowMs: 3_600_000 }],
    ["0/1m", undefined],
    ["10/0s", undefined],
    ["10 per minute", undefined],
  ] as const)("parses the rate limit %s", (value, expected) => {
    expect(parseRateLimit(value)).toEqual(expected);
  });

  it("documents every setting in .env.example with its real default", () => {
    const example = Object.fromEntries(
      readFileSync(".env.example", "utf8")
        .split("\n")
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => l.split("=", 2) as [string, string]),
    );
    expect(SETTINGS.filter((k) => !(k in example))).toEqual([]);
    expect(loadConfig(example)).toEqual(loadConfig({}));
  });
});
