import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_RULES } from "@/core/rules";
import { getConfig, loadConfig, resetConfig, parseRateLimit, SETTINGS } from "@/server/config";

describe("config", () => {
  it("defaults to the brief's rules, and treats empty variables as unset", () => {
    const config = loadConfig({ HIGH_VALUE_THRESHOLD_INR: "", SIM_SECONDS_PER_MINUTE: "  " });
    expect(config.rules).toEqual(DEFAULT_RULES);
    expect(config.simSecondsPerMinute).toBe(6);
    expect(config.rateLimits.chatUser).toEqual({ limit: 40, windowMs: 600_000 });
    expect(config.genie.turnTimeoutMs).toBe(90_000);
    expect(config.database.statementTimeoutMs).toBe(15_000);
  });

  it("has group order defaults, and refuses a link time over a day or a group over ten people", () => {
    const config = loadConfig({});
    expect(config.group).toEqual({ linkTtlMinutes: 120, maxMembers: 6 });
    expect(config.rateLimits).toMatchObject({ groupJoinUser: { limit: 20, windowMs: 600_000 }, groupJoinIp: { limit: 60, windowMs: 600_000 }, groupWriteUser: { limit: 20, windowMs: 600_000 } });
    expect(() => loadConfig({ GROUP_LINK_TTL_MINUTES: "1441" })).toThrow(/GROUP_LINK_TTL_MINUTES/);
    expect(() => loadConfig({ GROUP_MAX_MEMBERS: "11" })).toThrow(/GROUP_MAX_MEMBERS/);
    expect(() => loadConfig({ GROUP_MAX_MEMBERS: "1" })).toThrow(/GROUP_MAX_MEMBERS/);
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

  it("has location defaults, and reads and checks the location settings", () => {
    const config = loadConfig({});
    expect(config.location).toEqual({ cellRes: 8, podRes: 7 });
    expect(config.geocoder).toEqual({ url: "https://photon.komoot.io/api/", userAgent: "twiggy-genie", timeoutMs: 2_500, cacheTtlMs: 86_400_000, negativeCacheTtlMs: 600_000 });
    expect(config.rateLimits).toMatchObject({
      locationSearchUser: { limit: 10, windowMs: 60_000 },
      locationSearchGlobal: { limit: 60, windowMs: 60_000 },
      locationResolve: { limit: 30, windowMs: 60_000 },
    });
    expect(loadConfig({ H3_CELL_RES: "9", H3_POD_RES: "6" }).location).toEqual({ cellRes: 9, podRes: 6 });
    expect(() => loadConfig({ H3_CELL_RES: "5" })).toThrow(/H3_CELL_RES/);
    expect(() => loadConfig({ H3_CELL_RES: "10" })).toThrow(/H3_CELL_RES/);
    // A pod finer than the profile cell has no parent to take.
    expect(() => loadConfig({ H3_CELL_RES: "7", H3_POD_RES: "8" })).toThrow(/H3_POD_RES/);
  });

  it("takes GEOCODER_URL as an https URL, or 'off' to disable place search", () => {
    expect(loadConfig({ GEOCODER_URL: "off" }).geocoder.url).toBeUndefined();
    expect(loadConfig({ GEOCODER_URL: "https://photon.example.org/api/" }).geocoder.url).toBe("https://photon.example.org/api/");
    for (const bad of ["http://photon.example.org/api/", "photon.example.org", "ftp://x.test/"]) expect(() => loadConfig({ GEOCODER_URL: bad })).toThrow(/GEOCODER_URL/);
  });

  it("validates GENIE_FALLBACK_MODELS as provider:model ids", () => {
    expect(() => loadConfig({ GENIE_FALLBACK_MODELS: "groq:openai/gpt-oss-20b, groq:qwen/qwen3.8-27b" })).not.toThrow();
    expect(() => loadConfig({ GENIE_FALLBACK_MODELS: "groq:openai/gpt-oss-20b,gpt-oss" })).toThrow(/got "gpt-oss"[\s\S]*GENIE_FALLBACK_MODELS/);
    expect(() => loadConfig({ GENIE_FALLBACK_MODELS: "mystery:model" })).toThrow(/GENIE_FALLBACK_MODELS/);
    expect(() => loadConfig({ MODEL_ID: "ollama:qwen3:8b", GENIE_ALLOWED_MODELS: "deepseek:deepseek-flash,custom:big-pickle" })).not.toThrow();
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
        .filter((l) => /^[A-Z0-9_]+=/.test(l))
        .map((l) => l.split("=", 2) as [string, string]),
    );
    expect(SETTINGS.filter((k) => !(k in example))).toEqual([]);
    expect(loadConfig(example)).toEqual(loadConfig({}));
  });

  it("validates DATABASE_URL without echoing it", () => {
    expect(() => loadConfig({ DATABASE_URL: "postgresql://u:p@ep-x-pooler.neon.tech/db" })).not.toThrow();
    expect(() => loadConfig({ DATABASE_URL: "pglite://memory" })).not.toThrow();
    for (const bad of ["mysql://u:hunter2@h/db", "hunter2-not-a-url"]) {
      const error = (() => {
        try {
          loadConfig({ DATABASE_URL: bad });
        } catch (e) {
          return String(e);
        }
      })();
      expect(error).toMatch(/DATABASE_URL/);
      expect(error).not.toContain("hunter2");
    }
  });

  it("requires a postgres DATABASE_URL on Vercel", () => {
    expect(() => loadConfig({ VERCEL: "1" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ VERCEL: "1", DATABASE_URL: "pglite://memory" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ VERCEL: "1", DATABASE_URL: "postgres://u:p@h-pooler/db" })).not.toThrow();
  });

  it("reads TRUST_PROXY as 0 or 1 only", () => {
    expect(loadConfig({}).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: "1" }).trustProxy).toBe(true);
    expect(() => loadConfig({ TRUST_PROXY: "yes" })).toThrow(/TRUST_PROXY/);
  });

  describe("pooled-host warning", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      resetConfig();
    });
    const warnings = (url: string) => {
      vi.stubEnv("DATABASE_URL", url);
      resetConfig();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      getConfig();
      getConfig();
      const calls = warn.mock.calls.length;
      warn.mockRestore();
      return calls;
    };

    it("warns once for a direct Neon host and never for a pooled one", () => {
      expect(warnings("postgres://u:secret@ep-a.neon.tech/db")).toBe(1);
      expect(warnings("postgres://u:secret@ep-a-pooler.neon.tech/db")).toBe(0);
    });

    it("never warns for a local or Docker Postgres, which has no pooled host", () => {
      expect(warnings("postgres://twiggy:twiggy@127.0.0.1:5433/twiggy")).toBe(0);
      expect(warnings("postgres://twiggy:twiggy@db:5432/twiggy")).toBe(0);
    });

    it("warns once in production when no proxy setting makes per-IP buckets distinct", () => {
      const count = (env: Record<string, string>) => {
        vi.stubEnv("NODE_ENV", "production");
        for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
        resetConfig();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        getConfig();
        getConfig();
        const calls = warn.mock.calls.filter(([m]) => String(m).includes("TRUST_PROXY")).length;
        warn.mockRestore();
        vi.unstubAllEnvs();
        return calls;
      };
      expect(count({ VERCEL: "", TRUST_PROXY: "0" })).toBe(1);
      expect(count({ VERCEL: "", TRUST_PROXY: "1" })).toBe(0);
    });
  });
});
