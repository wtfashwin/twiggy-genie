import * as z from "zod";

import { isModelId } from "@/server/agent/models";
import { GROUP_MEMBERS_MAX, GROUP_MEMBERS_MIN } from "@/core/constants";
import { DEFAULT_RULES, type Rules } from "@/core/rules";

/**
 * Every tunable setting, read once from the environment and validated. Nothing else in
 * the server reads process.env for a tunable, so this file is the full list of knobs.
 * Unset or empty variables take the default. A bad value stops the server at boot
 * (src/instrumentation.ts) with the variable name, instead of failing on a request.
 */

/** A request budget written as "<count>/<window>", for example "40/10m". Units: s, m, h, d. */
export interface RateLimit {
  limit: number;
  windowMs: number;
}

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export function parseRateLimit(value: string): RateLimit | undefined {
  const match = /^(\d+)\s*\/\s*(\d+)\s*([smhd])$/.exec(value.trim());
  if (!match) return undefined;
  const limit = Number(match[1]);
  const windowMs = Number(match[2]) * UNIT_MS[match[3] as keyof typeof UNIT_MS];
  return limit > 0 && windowMs > 0 ? { limit, windowMs } : undefined;
}

const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);
const num = (fallback: number, min: number, max: number) => z.coerce.number().min(min).max(max).default(fallback);
const rate = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const parsed = parseRateLimit(value);
      if (!parsed) {
        ctx.addIssue({ code: "custom", message: `expected "<count>/<window>" such as "40/10m", got "${value}"` });
        return z.NEVER;
      }
      return parsed;
    });
// Read by src/server/agent/models.ts; validated here so a typo stops the boot.
const modelIds = z
  .string()
  .default("")
  .superRefine((value, ctx) => {
    for (const id of value.split(",").map((s) => s.trim()).filter(Boolean)) {
      if (!isModelId(id)) ctx.addIssue({ code: "custom", message: `expected "provider:model", got "${id}"` });
    }
  });
// TRUST_PROXY=1: a reverse proxy we control sets x-real-ip / x-forwarded-for, so per-IP limits may read them.
const flag = z.enum(["0", "1"]).default("0");
// Read by src/server/db/client.ts. The message never echoes the value: it holds the password.
const databaseUrl = z
  .string()
  .optional()
  .superRefine((value, ctx) => {
    if (value === undefined) return;
    try {
      if (/^(postgres(ql)?|pglite):$/.test(new URL(value).protocol)) return;
    } catch {}
    ctx.addIssue({ code: "custom", message: "expected a URL starting with postgres://, postgresql:// or pglite://" });
  });
// "off" disables place search. The host comes only from here, never from a request, so a caller cannot aim the proxy elsewhere.
const geocoderUrl = z
  .string()
  .default("https://photon.komoot.io/api/")
  .transform((value, ctx) => {
    if (value === "off") return undefined;
    try {
      if (new URL(value).protocol === "https:") return value;
    } catch {}
    ctx.addIssue({ code: "custom", message: 'expected an https:// URL, or "off" to disable place search' });
    return z.NEVER;
  });
// "auto" checks for bots only on Vercel, where BotID exists. Docker and local runs never call it.
const botCheck = z.enum(["auto", "on", "off"]).default("auto");
// The public origin of the site, for /llms.txt, robots.txt and the sitemap. Empty means "work it out from the request".
const publicUrl = z
  .string()
  .default("")
  .transform((value, ctx) => {
    if (value === "") return undefined;
    try {
      const url = new URL(value);
      if (/^https?:$/.test(url.protocol) && url.pathname === "/" && !url.search && !url.hash && !url.username) return url.origin;
    } catch {}
    ctx.addIssue({ code: "custom", message: 'expected an http:// or https:// address with no path, such as "https://twiggy.example"' });
    return z.NEVER;
  });
const secret = z.string().min(16, "use at least 16 characters").optional();

const EnvSchema = z.object({
  // Business rules. Defaults are the Twiggy brief's.
  HIGH_VALUE_THRESHOLD_INR: int(DEFAULT_RULES.highValueThresholdInr, 1, 10_000_000),
  CONFIRMATION_TTL_SECONDS: int(DEFAULT_RULES.confirmationTtlSeconds, 30, 86_400),
  MAX_QTY_PER_LINE: int(DEFAULT_RULES.maxQtyPerLine, 1, 1_000),
  DELIVERY_RADIUS_KM: num(DEFAULT_RULES.deliveryRadiusKm, 0.5, 100),
  TRAVEL_MINUTES_PER_KM: num(DEFAULT_RULES.travelMinutesPerKm, 0.1, 30),
  // Order simulator: real seconds per simulated minute. 6 plays a 40-minute delivery in 4 minutes.
  SIM_SECONDS_PER_MINUTE: num(6, 0.01, 60),
  // Sessions and tokens.
  SESSION_TTL_DAYS: int(30, 1, 365),
  EVAL_TOKEN_TTL_DAYS: int(7, 1, 90),
  SESSIONS_MAX_PER_USER: int(10, 1, 1_000),
  API_TOKENS_MAX_ACTIVE: int(20, 1, 1_000),
  TOKEN_CACHE_TTL_SECONDS: int(60, 0, 3_600),
  TOKEN_CACHE_MAX_ENTRIES: int(10_000, 100, 1_000_000),
  // Rate limits.
  RATE_LIMIT_SIGNUP_IP: rate("10/1m"),
  RATE_LIMIT_LOGIN_IP: rate("30/1m"),
  RATE_LIMIT_LOGIN_EMAIL: rate("10/10m"),
  RATE_LIMIT_EVAL_TOKEN_IP: rate("120/1m"),
  RATE_LIMIT_ADMIN_IP: rate("30/1m"),
  RATE_LIMIT_MCP_TOKEN: rate("240/1m"),
  RATE_LIMIT_MCP_AUTH_FAILURE_IP: rate("30/1m"),
  RATE_LIMIT_CHAT_USER: rate("40/10m"),
  RATE_LIMIT_CHAT_GLOBAL: rate("1500/1h"),
  RATE_LIMIT_SEARCH_INDEX_USER: rate("30/1m"),
  // Location: H3 resolutions (res 8 is about a neighbourhood: stored on the profile; its res-7 parent is the pod) and place search.
  H3_CELL_RES: int(8, 6, 9),
  H3_POD_RES: int(7, 5, 9),
  GEOCODER_URL: geocoderUrl,
  // Sent to the place-search service: keep it generic, no contact details.
  GEOCODER_USER_AGENT: z.string().min(1).max(100).default("twiggy-genie"),
  GEOCODER_TIMEOUT_MS: int(2_500, 200, 10_000),
  GEOCODER_CACHE_TTL_S: int(86_400, 0, 2_592_000),
  GEOCODER_NEG_CACHE_TTL_S: int(600, 0, 86_400),
  RATE_LIMIT_LOCATION_SEARCH_USER: rate("10/1m"),
  RATE_LIMIT_LOCATION_SEARCH_GLOBAL: rate("60/1m"),
  RATE_LIMIT_LOCATION_RESOLVE: rate("30/1m"),
  // Account security.
  RATE_LIMIT_SIGNUP_EMAIL: rate("5/1h"),
  RATE_LIMIT_PASSWORD_CHANGE_USER: rate("5/1h"),
  RATE_LIMIT_LOGOUT_ALL_USER: rate("10/1h"),
  // Sign-up checks that the email's domain can receive mail. Only definite answers are cached.
  EMAIL_DNS_TIMEOUT_MS: int(1_500, 100, 10_000),
  EMAIL_DNS_CACHE_TTL_S: int(3_600, 0, 86_400),
  EMAIL_DNS_CACHE_MAX: int(1_000, 1, 100_000),
  // Genie agent.
  GENIE_MAX_STEPS: int(10, 2, 50),
  GENIE_MAX_HISTORY_MESSAGES: int(40, 4, 400),
  // Tried in order after MODEL_ID when its daily quota is gone, e.g. "groq:openai/gpt-oss-20b".
  GENIE_FALLBACK_MODELS: modelIds,
  // A turn the model has not finished by then ends with a clear message, before the chat route's 120 s limit.
  GENIE_TURN_TIMEOUT_SECONDS: num(90, 10, 110),
  // Live order tracking (server-sent events). The stream must end before the route's 60 s limit.
  TRACKING_RECHECK_SECONDS: num(5, 1, 60),
  TRACKING_STREAM_SECONDS: int(50, 5, 55),
  // Group orders: how long a link works, how many people fit, and limits on joining and sharing.
  GROUP_LINK_TTL_MINUTES: int(120, 1, 1_440),
  GROUP_MAX_MEMBERS: int(6, GROUP_MEMBERS_MIN, GROUP_MEMBERS_MAX),
  RATE_LIMIT_GROUP_JOIN_USER: rate("20/10m"),
  RATE_LIMIT_GROUP_JOIN_IP: rate("60/10m"),
  RATE_LIMIT_GROUP_WRITE_USER: rate("20/10m"),
  // Telemetry and retention.
  TOOL_LOG_SAMPLE_RATE: num(1, 0, 1),
  RETENTION_TOOL_CALLS_DAYS: int(30, 1, 3_650),
  RETENTION_CONFIRMATIONS_DAYS: int(7, 1, 365),
  RETENTION_EVAL_USERS_DAYS: int(14, 1, 365),
  CLEANUP_BATCH_SIZE: int(5_000, 100, 100_000),
  // Required on Vercel, where the embedded PGlite cannot persist; development leaves it unset.
  DATABASE_URL: databaseUrl,
  // Database pool (per server instance). Use Neon's pooled connection string in production.
  DATABASE_POOL_MAX: int(5, 1, 100),
  DATABASE_IDLE_TIMEOUT_MS: int(10_000, 1_000, 600_000),
  DATABASE_CONNECT_TIMEOUT_MS: int(5_000, 500, 60_000),
  // Longest a single statement may run, lock waits included; set on the database by migrateDb.
  DATABASE_STATEMENT_TIMEOUT_MS: int(15_000, 1_000, 600_000),
  // Bot check on sign-up and login (Vercel BotID, Basic level).
  BOT_CHECK: botCheck,
  // Network. Off by default: those headers are client-controlled without a proxy.
  TRUST_PROXY: flag,
  // The site's own address, when the request cannot tell it (plain-http self-host, a proxy that does not forward the host).
  PUBLIC_URL: publicUrl,
  // Secrets.
  CRON_SECRET: secret,
  EVAL_RUNNER_KEY: secret,
  // Enables POST /api/admin/stock. Unset means that route answers 404.
  ADMIN_KEY: secret,
}).refine((e) => e.H3_POD_RES <= e.H3_CELL_RES, { path: ["H3_POD_RES"], error: "must not be finer than H3_CELL_RES" });

/** Every environment variable this server reads, for docs and the .env.example drift test. */
export const SETTINGS = Object.keys(EnvSchema.shape);

export interface Config {
  rules: Rules;
  simSecondsPerMinute: number;
  sessionTtlMs: number;
  evalTokenTtlMs: number;
  sessionsMaxPerUser: number;
  apiTokensMaxActive: number;
  tokenCache: { ttlMs: number; maxEntries: number };
  rateLimits: {
    signupIp: RateLimit;
    loginIp: RateLimit;
    loginEmail: RateLimit;
    evalTokenIp: RateLimit;
    adminIp: RateLimit;
    mcpToken: RateLimit;
    mcpAuthFailureIp: RateLimit;
    chatUser: RateLimit;
    chatGlobal: RateLimit;
    searchIndexUser: RateLimit;
    locationSearchUser: RateLimit;
    locationSearchGlobal: RateLimit;
    locationResolve: RateLimit;
    signupEmail: RateLimit;
    passwordChangeUser: RateLimit;
    logoutAllUser: RateLimit;
    groupJoinUser: RateLimit;
    groupJoinIp: RateLimit;
    groupWriteUser: RateLimit;
  };
  group: { linkTtlMinutes: number; maxMembers: number };
  emailDns: { timeoutMs: number; cacheTtlMs: number; cacheMax: number };
  location: { cellRes: number; podRes: number };
  /** `url` is undefined when place search is switched off. */
  geocoder: { url?: string; userAgent: string; timeoutMs: number; cacheTtlMs: number; negativeCacheTtlMs: number };
  genie: { maxSteps: number; maxHistoryMessages: number; turnTimeoutMs: number };
  tracking: { recheckMs: number; streamMs: number };
  telemetry: { toolLogSampleRate: number };
  retention: { toolCallsDays: number; confirmationsDays: number; evalUsersDays: number; batchSize: number };
  database: { poolMax: number; idleTimeoutMs: number; connectTimeoutMs: number; statementTimeoutMs: number };
  /** True when sign-up and login must pass the BotID check. */
  botCheck: boolean;
  trustProxy: boolean;
  /** The configured public origin, if any. */
  publicUrl?: string;
  secrets: { cronSecret?: string; evalRunnerKey?: string; adminKey?: string };
}

const DAY_MS = 86_400_000;

/** Pure: builds the config from an environment map. Throws one error that lists every bad variable. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) throw new Error(`Invalid Twiggy settings:\n${z.prettifyError(parsed.error)}`);
  const e = parsed.data;
  if (env.VERCEL && !/^postgres(ql)?:/.test(e.DATABASE_URL ?? "")) {
    throw new Error("Invalid Twiggy settings:\n✖ on Vercel, expected a postgres:// or postgresql:// URL, because PGlite cannot persist on serverless\n  → at DATABASE_URL");
  }
  return {
    rules: Object.freeze({
      highValueThresholdInr: e.HIGH_VALUE_THRESHOLD_INR,
      confirmationTtlSeconds: e.CONFIRMATION_TTL_SECONDS,
      maxQtyPerLine: e.MAX_QTY_PER_LINE,
      deliveryRadiusKm: e.DELIVERY_RADIUS_KM,
      travelMinutesPerKm: e.TRAVEL_MINUTES_PER_KM,
    }),
    simSecondsPerMinute: e.SIM_SECONDS_PER_MINUTE,
    sessionTtlMs: e.SESSION_TTL_DAYS * DAY_MS,
    evalTokenTtlMs: e.EVAL_TOKEN_TTL_DAYS * DAY_MS,
    sessionsMaxPerUser: e.SESSIONS_MAX_PER_USER,
    apiTokensMaxActive: e.API_TOKENS_MAX_ACTIVE,
    tokenCache: { ttlMs: e.TOKEN_CACHE_TTL_SECONDS * 1_000, maxEntries: e.TOKEN_CACHE_MAX_ENTRIES },
    rateLimits: {
      signupIp: e.RATE_LIMIT_SIGNUP_IP,
      loginIp: e.RATE_LIMIT_LOGIN_IP,
      loginEmail: e.RATE_LIMIT_LOGIN_EMAIL,
      evalTokenIp: e.RATE_LIMIT_EVAL_TOKEN_IP,
      adminIp: e.RATE_LIMIT_ADMIN_IP,
      mcpToken: e.RATE_LIMIT_MCP_TOKEN,
      mcpAuthFailureIp: e.RATE_LIMIT_MCP_AUTH_FAILURE_IP,
      chatUser: e.RATE_LIMIT_CHAT_USER,
      chatGlobal: e.RATE_LIMIT_CHAT_GLOBAL,
      searchIndexUser: e.RATE_LIMIT_SEARCH_INDEX_USER,
      locationSearchUser: e.RATE_LIMIT_LOCATION_SEARCH_USER,
      locationSearchGlobal: e.RATE_LIMIT_LOCATION_SEARCH_GLOBAL,
      locationResolve: e.RATE_LIMIT_LOCATION_RESOLVE,
      signupEmail: e.RATE_LIMIT_SIGNUP_EMAIL,
      passwordChangeUser: e.RATE_LIMIT_PASSWORD_CHANGE_USER,
      logoutAllUser: e.RATE_LIMIT_LOGOUT_ALL_USER,
      groupJoinUser: e.RATE_LIMIT_GROUP_JOIN_USER,
      groupJoinIp: e.RATE_LIMIT_GROUP_JOIN_IP,
      groupWriteUser: e.RATE_LIMIT_GROUP_WRITE_USER,
    },
    group: { linkTtlMinutes: e.GROUP_LINK_TTL_MINUTES, maxMembers: e.GROUP_MAX_MEMBERS },
    emailDns: { timeoutMs: e.EMAIL_DNS_TIMEOUT_MS, cacheTtlMs: e.EMAIL_DNS_CACHE_TTL_S * 1_000, cacheMax: e.EMAIL_DNS_CACHE_MAX },
    location: { cellRes: e.H3_CELL_RES, podRes: e.H3_POD_RES },
    geocoder: {
      url: e.GEOCODER_URL,
      userAgent: e.GEOCODER_USER_AGENT,
      timeoutMs: e.GEOCODER_TIMEOUT_MS,
      cacheTtlMs: e.GEOCODER_CACHE_TTL_S * 1_000,
      negativeCacheTtlMs: e.GEOCODER_NEG_CACHE_TTL_S * 1_000,
    },
    genie: { maxSteps: e.GENIE_MAX_STEPS, maxHistoryMessages: e.GENIE_MAX_HISTORY_MESSAGES, turnTimeoutMs: e.GENIE_TURN_TIMEOUT_SECONDS * 1000 },
    tracking: { recheckMs: e.TRACKING_RECHECK_SECONDS * 1_000, streamMs: e.TRACKING_STREAM_SECONDS * 1_000 },
    telemetry: { toolLogSampleRate: e.TOOL_LOG_SAMPLE_RATE },
    retention: {
      toolCallsDays: e.RETENTION_TOOL_CALLS_DAYS,
      confirmationsDays: e.RETENTION_CONFIRMATIONS_DAYS,
      evalUsersDays: e.RETENTION_EVAL_USERS_DAYS,
      batchSize: e.CLEANUP_BATCH_SIZE,
    },
    database: {
      poolMax: e.DATABASE_POOL_MAX,
      idleTimeoutMs: e.DATABASE_IDLE_TIMEOUT_MS,
      connectTimeoutMs: e.DATABASE_CONNECT_TIMEOUT_MS,
      statementTimeoutMs: e.DATABASE_STATEMENT_TIMEOUT_MS,
    },
    botCheck: e.BOT_CHECK === "on" || (e.BOT_CHECK === "auto" && onVercel(env)),
    trustProxy: e.TRUST_PROXY === "1",
    publicUrl: e.PUBLIC_URL,
    secrets: { cronSecret: e.CRON_SECRET, evalRunnerKey: e.EVAL_RUNNER_KEY, adminKey: e.ADMIN_KEY },
  };
}

let cached: Config | undefined;

/** Neon's direct host exhausts connections under serverless fan-out; its pooled host contains "-pooler". Warns once per process. */
function warnIfNotPooled(url: string | undefined): void {
  // Only Neon hosts have a pooled twin; a local or Docker Postgres has nothing to switch to.
  const host = url && /^postgres(ql)?:/.test(url) ? new URL(url).hostname : "";
  if (host.endsWith(".neon.tech") && !host.includes("-pooler")) {
    console.warn('config: DATABASE_URL host is not a Neon pooled host (no "-pooler" in its name). Serverless instances may exhaust connections.');
  }
}

/** Without TRUST_PROXY every caller shares one per-IP bucket, so behind a proxy one client can lock out the rest. */
function warnIfUnproxied(config: Config): void {
  if (process.env.NODE_ENV === "production" && !process.env.VERCEL && !config.trustProxy) {
    console.warn("config: TRUST_PROXY is not 1, so all callers share one per-IP rate-limit bucket. Set TRUST_PROXY=1 behind a reverse proxy.");
  }
}

/** The process-wide config, parsed on first use. */
/** True on Vercel. The one place the platform flag is read for the UI, next to BOT_CHECK=auto. */
export function onVercel(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL === "1";
}

export function getConfig(): Config {
  if (!cached) {
    cached = loadConfig(process.env);
    warnIfNotPooled(process.env.DATABASE_URL);
    warnIfUnproxied(cached);
  }
  return cached;
}

/** Tests that change process.env call this so the next getConfig() reads it again. */
export function resetConfig(): void {
  cached = undefined;
}
