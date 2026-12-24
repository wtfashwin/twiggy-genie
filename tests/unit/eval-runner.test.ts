import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { genieSession } from "../../evals/drivers";
import { markdown, quantile, servedBy, summarize, turnCostUsd, type Pricing, type RunMeta } from "../../evals/report";
import { checkResume, defaultConcurrency, isQuota, latestRecords, readJsonl, pendingJobs, QUOTA, resumeCommand, stopReason, writesReadme, requestsMade, budgetReason, wrongModel, type RunIdentity } from "../../evals/resume";
import type { TaskRecord, TurnRecord } from "../../evals/types";

const turn = (extra: Partial<TurnRecord> = {}): TurnRecord => ({ user: "u", act: "request", text: "", tools: [], latencyMs: 1000, ...extra });
const task = (intentId: number, trial: number, extra: Partial<TaskRecord> = {}): TaskRecord => ({ intentId, trial, text: "t", turns: [turn()], checks: [{ key: "k", pass: true }], violations: [], success: true, orderPlaced: false, ...extra });
const job = (id: number, trial: number) => ({ intent: { id }, trial });

const identity: RunIdentity = { suite: "intents", agent: "genie", model: "groq:openai/gpt-oss-120b", gitSha: "abc1234", datasetSha256: "d", maxUserTurns: 5, trials: 1 };

describe("resume", () => {
  it("skips finished tasks and re-runs errored or missing ones", () => {
    const history = [task(1, 1), task(2, 1, { error: "boom" }), task(3, 1, { error: QUOTA }), task(3, 1)];
    expect(pendingJobs([job(1, 1), job(2, 1), job(3, 1), job(4, 1)], history).map((j) => j.intent.id)).toEqual([2, 4]);
  });

  it("keeps the latest record per intent and trial", () => {
    const latest = latestRecords([task(2, 1, { error: "boom" }), task(1, 1), task(2, 1)]);
    expect(latest.map((t) => [t.intentId, t.error])).toEqual([[1, undefined], [2, undefined]]);
  });

  it("accepts an identical identity", () => expect(() => checkResume(identity, { ...identity })).not.toThrow());

  it("refuses on any mismatch", () => {
    for (const change of [{ suite: "scenarios" }, { agent: "bare" }, { model: "x" }, { gitSha: "def5678" }, { datasetSha256: "e" }, { maxUserTurns: 6 }, { trials: 2 }]) {
      expect(() => checkResume(identity, { ...identity, ...change })).toThrow(/refused/);
    }
  });

  it("refuses a dirty tree and a missing meta file", () => {
    const dirty = { ...identity, gitSha: "abc1234-dirty" };
    expect(() => checkResume(dirty, dirty)).toThrow(/dirty/);
    expect(() => checkResume(undefined, identity)).toThrow(/missing/);
  });

  it("prints the original command with a single --resume", () => {
    expect(resumeCommand(["--suite", "intents", "--resume", "old.jsonl", "--trials", "2"], "new.jsonl")).toBe("pnpm eval --suite intents --trials 2 --resume new.jsonl");
  });
});

describe("stopping", () => {
  it("stops on a quota error", () => expect(stopReason(task(1, 1, { error: QUOTA }), 8)).toMatch(/quota/));

  it("stops when requests left fall below the minimum, using the latest turn that reports it", () => {
    const t = task(1, 1, { turns: [turn({ requestsLeft: 50 }), turn({ requestsLeft: 7 }), turn()] });
    expect(stopReason(t, 8)).toMatch(/only 7 requests left/);
    expect(stopReason(t, 7)).toBeUndefined();
    expect(stopReason(task(1, 1), 8)).toBeUndefined();
  });

  it("defaults to one worker for groq models", () => {
    expect([defaultConcurrency("groq:openai/gpt-oss-20b"), defaultConcurrency("openrouter:x/y"), defaultConcurrency(undefined)]).toEqual([1, 3, 1]);
  });
});

describe("quota detection", () => {
  const api = (message: string, retryAfter?: string) => Object.assign(new Error(message), { statusCode: 429, responseHeaders: retryAfter ? { "retry-after": retryAfter } : {} });

  it("treats the server quota code and a daily provider 429 as quota", () => {
    expect(isQuota(Object.assign(new Error("x"), { code: QUOTA }))).toBe(true);
    expect(isQuota(api("Rate limit reached ... on requests per day (RPD)"))).toBe(true);
    expect(isQuota(api("slow down", "3600"))).toBe(true);
  });

  it("leaves a per-minute 429 and other errors to the retry", () => {
    expect(isQuota(api("Rate limit reached on tokens per minute", "12"))).toBe(false);
    expect(isQuota(new Error("boom"))).toBe(false);
  });
});

describe("partial results", () => {
  it("keeps the README for a finished run only", () => {
    expect([writesReadme(true, undefined), writesReadme(true, "model quota exhausted"), writesReadme(false, undefined)]).toEqual([true, false, false]);
  });

  it("skips a half-written last line", () => {
    const file = join(mkdtempSync(join(tmpdir(), "evals-")), "r.jsonl");
    writeFileSync(file, `${JSON.stringify(task(1, 1))}\n{"intentId":2,"tri`);
    expect(readJsonl(file).map((t) => t.intentId)).toEqual([1]);
  });
});

describe("cost", () => {
  const pricing: Pricing = { inputPerMTokUsd: 0.33, cachedInputPerMTokUsd: 0.165, outputPerMTokUsd: 0.71, source: "s" };
  const meta: RunMeta = { agent: "genie", model: "m", baseUrl: "b", gitSha: "g", datasetSha256: "d", startedAt: "2026-12-22T00:00:00Z", trials: 1, maxUserTurns: 5, pricing };

  it("bills cached input at the cached rate", () => {
    const t = turn({ inputTokens: 17_650, cachedInputTokens: 10_000, outputTokens: 507 });
    expect(turnCostUsd(t, pricing)).toBeCloseTo((7_650 * 0.33 + 10_000 * 0.165 + 507 * 0.71) / 1e6, 10);
  });

  it("reports cached share and the free-tier label", () => {
    const tasks = [task(1, 1, { turns: [turn({ inputTokens: 1000, cachedInputTokens: 400, outputTokens: 100 })] })];
    const s = summarize(meta, tasks);
    expect(s.tokens.cached).toBe(400);
    expect(s.cost?.estimated).toBe(true);
    expect(markdown(s, tasks)).toContain("1,000 in, 400 of them cached / 100 out tokens");
    expect(markdown(s, tasks)).toContain("estimated at list prices, source: s");
    expect(markdown(s, tasks)).not.toContain("rejected");
  });

  it("discloses requests Groq rejected, whose tokens are missing from the counts", () => {
    const tasks = [task(1, 1, { turns: [turn({ modelId: "groq:openai/gpt-oss-120b", inputTokens: 1000, outputTokens: 100, rejectedRequests: 2 }), turn({ rejectedRequests: 1 })] })];
    const s = summarize(meta, tasks);
    expect(s.rejectedRequests).toBe(3);
    expect(markdown(s, tasks)).toContain("| Model requests groq rejected and Genie re-sent | 3 (billed against the quota; their tokens are not in the counts above) |");
  });
});

describe("report labels", () => {
  const pricing: Pricing = { inputPerMTokUsd: 1, cachedInputPerMTokUsd: 1, outputPerMTokUsd: 1, source: "https://example.test/prices" };
  const meta: RunMeta = { agent: "genie", model: "mistral:large", baseUrl: "b", gitSha: "g", datasetSha256: "d", startedAt: "2026-12-22T00:00:00Z", trials: 1, maxUserTurns: 5, pricing };

  it("names the pricing source and the served provider, not Groq", () => {
    const tasks = [task(1, 1, { turns: [turn({ modelId: "mistral:large", inputTokens: 10, outputTokens: 5, rejectedRequests: 1 })] })];
    const md = markdown(summarize(meta, tasks), tasks);
    expect(md).toContain("estimated at list prices, source: https://example.test/prices");
    expect(md).toContain("Model requests mistral rejected");
    expect(md).not.toMatch(/Groq|free tier/);
  });

  it("keeps an unpriced model as not reported", () => {
    const tasks = [task(1, 1, { turns: [turn({ modelId: "mistral:large", inputTokens: 10, outputTokens: 5 })] })];
    expect(markdown(summarize({ ...meta, pricing: undefined }, tasks), tasks)).toContain("not reported by provider");
  });
});

describe("request budget", () => {
  it("counts model requests: one per step of a model turn plus rejected re-sends, none for gate turns", () => {
    const t = task(1, 1, { turns: [turn(), turn({ path: "gate" }), turn({ rejectedRequests: 2 })] });
    expect(requestsMade(t)).toBe(4);
    expect(requestsMade(task(1, 1, { turns: [turn({ steps: 3 }), turn({ steps: 2, rejectedRequests: 1 })] }))).toBe(6);
  });

  it("stops once the budget is spent, and never without one", () => {
    expect(budgetReason(9, 10)).toBeUndefined();
    expect(budgetReason(10, 10)).toMatch(/10 requests.*--max-requests 10/);
    expect(budgetReason(1000, undefined)).toBeUndefined();
  });
});

describe("served model", () => {
  it("flags a turn served by a model other than the one requested", () => {
    expect(wrongModel(task(1, 1, { turns: [turn({ modelId: "a:x", modelsUsed: ["b:y"] })] }), "a:x")).toMatch(/b:y.*a:x/);
    expect(wrongModel(task(1, 1, { turns: [turn({ modelId: "b:y" })] }), "a:x")).toMatch(/b:y/);
  });

  it("accepts the requested model, gate turns and an unset request", () => {
    expect(wrongModel(task(1, 1, { turns: [turn({ modelId: "a:x", modelsUsed: ["a:x"] }), turn({ path: "gate", modelId: "z:z" })] }), "a:x")).toBeUndefined();
    expect(wrongModel(task(1, 1, { turns: [turn({ modelId: "b:y" })] }), undefined)).toBeUndefined();
  });
});

describe("pricing.json", () => {
  const table = JSON.parse(readFileSync("evals/pricing.json", "utf8")) as { models: Record<string, Pricing & { date: string }> };

  it("has the three Groq chat models, well formed", () => {
    expect(Object.keys(table.models).sort()).toEqual(["groq:openai/gpt-oss-120b", "groq:openai/gpt-oss-20b", "groq:qwen/qwen3.8-27b"]);
    for (const [id, p] of Object.entries(table.models)) {
      expect(p.inputPerMTokUsd).toBeGreaterThan(0);
      expect(p.outputPerMTokUsd).toBeGreaterThan(0);
      expect(p.cachedInputPerMTokUsd).toBe(id.includes("gpt-oss") ? p.inputPerMTokUsd / 2 : p.inputPerMTokUsd);
      expect(p.source).toMatch(/^https:\/\//);
      expect(p.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe("honest numbers", () => {
  const meta: RunMeta = { agent: "genie", model: "m", baseUrl: "b", gitSha: "g", datasetSha256: "d", startedAt: "2026-12-22T00:00:00Z", trials: 1, maxUserTurns: 5 };

  it("counts errored tasks as failures in the success rate and reports them", () => {
    const tasks = [task(1, 1), task(2, 1, { error: "boom", success: false }), task(3, 1, { error: QUOTA, success: false }), task(4, 1)];
    const s = summarize(meta, tasks);
    expect([s.successes, s.tasks, s.errored, s.successRate]).toEqual([2, 4, 2, 0.5]);
    expect(markdown(s, tasks)).toContain("50.0% (2/4), of which 2 errored and counted as failures");
  });

  it("never passes a task with an empty check list", () => {
    const tasks = [task(1, 1, { checks: [] }), task(2, 1)];
    const s = summarize(meta, tasks);
    expect(s.successes).toBe(1);
    expect(markdown(s, tasks)).toContain("no checks (oracle error)");
  });

  it("uses nearest rank for quantiles", () => {
    const v = Array.from({ length: 20 }, (_, i) => i + 1);
    expect([quantile(v, 0.5), quantile(v, 0.95), quantile(v, 1), quantile(v, 0), quantile([7], 0.95), quantile([], 0.5)]).toEqual([10, 19, 20, 1, 7, 0]);
  });

  it("reports model-turn and gate-turn latency apart, with n next to p95", () => {
    const turns = [turn({ latencyMs: 20, path: "gate" }), turn({ latencyMs: 20, path: "gate" }), turn({ latencyMs: 4000 }), turn({ latencyMs: 8000 })];
    const tasks = [task(1, 1, { turns })];
    const s = summarize(meta, tasks);
    expect(s.latencyMs.modelTurn).toEqual({ p50: 4000, p95: 8000, n: 2 });
    expect(s.latencyMs.gateTurn).toEqual({ p50: 20, p95: 20, n: 2 });
    expect(s.latencyMs.task).toEqual({ p50: 12040, p95: 12040, n: 1 });
    const md = markdown(s, tasks);
    expect(md).toContain("Latency per model turn p50 / p95 | 4.0 s / 8.0 s (n=2)");
    expect(md).toContain("Latency per gate turn p50 / p95 | 0.0 s / 0.0 s (n=2)");
  });

  it("writes the stop reason into the summary of the tasks that finished", () => {
    const tasks = [task(1, 1)];
    const s = summarize(meta, tasks, "fatal error: no key");
    expect(s.stopped).toBe("fatal error: no key");
    expect(markdown(s, tasks)).toContain("**Stopped early: fatal error: no key.**");
    expect(summarize(meta, tasks).stopped).toBeUndefined();
    expect(summarize(meta, []).successRate).toBe(0);
  });
});

describe("servedBy", () => {
  const task = (turns: Partial<TurnRecord>[]) => ({ turns }) as unknown as TaskRecord;

  it("counts model turns per model, including a turn that spilled onto a fallback", () => {
    const tasks = [task([{ path: "model", modelId: "b", modelsUsed: ["a", "b"] }, { path: "gate", modelId: "a" }]), task([{ path: "model", modelId: "a" }])];
    expect(servedBy(tasks)).toBe("a (2), b (1)");
  });

  it("says n/a when only the code gates ran", () => {
    expect(servedBy([task([{ path: "gate", modelId: "a" }])])).toBe("n/a");
  });
});

describe("genieSession", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps an empty modelsUsed, so a turn no model served is not credited to the default model", async () => {
    const chunks = [{ type: "start", messageMetadata: { modelId: "a", path: "model", modelsUsed: [], errorCode: "LLM_QUOTA_EXHAUSTED" } }, { type: "finish" }];
    const body = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const record = await genieSession("http://x", "t", {}).send("hi", "request");
    expect(record.modelsUsed).toEqual([]);
    expect(servedBy([{ turns: [record] } as unknown as TaskRecord])).toBe("n/a");
  });
});
