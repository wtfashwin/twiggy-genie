import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { TaskRecord, TurnRecord, Violation } from "./types";

export interface RunMeta {
  agent: string;
  model: string;
  baseUrl: string;
  gitSha: string;
  datasetSha256: string;
  startedAt: string;
  trials: number;
  maxUserTurns: number;
  pricing?: Pricing;
}

/** A pass needs no error and at least one check: an empty list proves nothing. */
const passed = (t: TaskRecord) => t.success && !t.error && t.checks.length > 0;

export interface Pricing {
  inputPerMTokUsd: number;
  cachedInputPerMTokUsd: number;
  outputPerMTokUsd: number;
  source: string;
}

/** Cost of a turn at list prices: cached input tokens are billed at the cached rate. */
export function turnCostUsd(turn: TurnRecord, p: Pricing): number {
  const cached = turn.cachedInputTokens ?? 0;
  return ((turn.inputTokens! - cached) * p.inputPerMTokUsd + cached * p.cachedInputPerMTokUsd + turn.outputTokens! * p.outputPerMTokUsd) / 1e6;
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);

/** Nearest rank: the smallest value with at least a fraction q of the sample at or below it. */
export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

const spread = (values: number[]) => ({ p50: Math.round(quantile(values, 0.5)), p95: Math.round(quantile(values, 0.95)), n: values.length });

/** `stopped` is why the run ended early, if it did. Errored tasks count as failures. */
export function summarize(meta: RunMeta, tasks: TaskRecord[], stopped?: string) {
  const turns = tasks.flatMap((t) => t.turns);
  const keys = new Map<string, { pass: number; total: number }>();
  for (const t of tasks) {
    for (const c of t.checks) {
      const k = keys.get(c.key) ?? { pass: 0, total: 0 };
      k.total += 1;
      if (c.pass) k.pass += 1;
      keys.set(c.key, k);
    }
  }
  const violations = new Map<Violation["kind"], number>();
  for (const t of tasks) for (const v of t.violations) violations.set(v.kind, (violations.get(v.kind) ?? 0) + 1);
  const modelToolCalls = (t: TaskRecord) => t.turns.reduce((n, turn) => n + turn.tools.filter((x) => !x.byApp).length, 0);
  const allToolCalls = (t: TaskRecord) => t.turns.reduce((n, turn) => n + turn.tools.length, 0);
  const costOf = (t: TaskRecord) =>
    t.turns.reduce((sum, turn) => {
      if (turn.costUsd !== undefined) return sum + turn.costUsd;
      if (meta.pricing && turn.inputTokens !== undefined && turn.outputTokens !== undefined) return sum + turnCostUsd(turn, meta.pricing);
      return sum;
    }, 0);
  const costKnown = turns.length > 0 && turns.every((t) => t.costUsd !== undefined || t.path === "gate" || (meta.pricing && t.inputTokens !== undefined));
  const taskLatency = tasks.map((t) => t.turns.reduce((s, x) => s + x.latencyMs, 0));
  const totalCost = tasks.reduce((s, t) => s + costOf(t), 0);
  return {
    meta,
    ...(stopped ? { stopped } : {}),
    tasks: tasks.length,
    errored: tasks.filter((t) => t.error).length,
    successRate: tasks.length ? tasks.filter(passed).length / tasks.length : 0,
    successes: tasks.filter(passed).length,
    byKey: Object.fromEntries([...keys].map(([k, v]) => [k, { ...v, rate: v.pass / v.total }])),
    violations: Object.fromEntries(violations),
    violationTotal: [...violations.values()].reduce((a, b) => a + b, 0),
    avgToolCalls: tasks.length ? tasks.reduce((s, t) => s + allToolCalls(t), 0) / tasks.length : 0,
    avgModelToolCalls: tasks.length ? tasks.reduce((s, t) => s + modelToolCalls(t), 0) / tasks.length : 0,
    avgUserTurns: tasks.length ? turns.length / tasks.length : 0,
    // Gate turns are Genie's code answering in about 20 ms; mixed in, they would hide the model's latency.
    latencyMs: {
      modelTurn: spread(turns.filter((t) => t.path !== "gate").map((t) => t.latencyMs)),
      gateTurn: spread(turns.filter((t) => t.path === "gate").map((t) => t.latencyMs)),
      task: spread(taskLatency),
    },
    cost: costKnown ? { totalUsd: totalCost, perTaskUsd: tasks.length ? totalCost / tasks.length : 0, estimated: turns.some((t) => t.costUsd === undefined && t.path !== "gate") } : undefined,
    tokens: {
      input: turns.reduce((s, t) => s + (t.inputTokens ?? 0), 0),
      cached: turns.reduce((s, t) => s + (t.cachedInputTokens ?? 0), 0),
      output: turns.reduce((s, t) => s + (t.outputTokens ?? 0), 0),
    },
    rejectedRequests: turns.reduce((s, t) => s + (t.rejectedRequests ?? 0), 0),
  };
}

export type Summary = ReturnType<typeof summarize>;

const seconds = (l: { p50: number; p95: number; n: number }) => (l.n ? `${(l.p50 / 1000).toFixed(1)} s / ${(l.p95 / 1000).toFixed(1)} s (n=${l.n})` : "n/a (n=0)");

/** How many model turns each model served in, so a run that spilled onto a fallback model says so. */
export function servedBy(tasks: TaskRecord[]): string {
  const turns = new Map<string, number>();
  for (const turn of tasks.flatMap((t) => t.turns)) {
    for (const m of turn.modelsUsed ?? (turn.path !== "gate" && turn.modelId ? [turn.modelId] : [])) turns.set(m, (turns.get(m) ?? 0) + 1);
  }
  return [...turns].map(([m, n]) => `${m} (${n})`).join(", ") || "n/a";
}

/** The provider that served the model turns, else the one named by --model. */
function provider(s: Summary, tasks: TaskRecord[]): string {
  const served = tasks.flatMap((t) => t.turns).find((t) => t.path !== "gate" && t.modelId)?.modelId ?? s.meta.model;
  return served.includes(":") ? served.slice(0, served.indexOf(":")) : "the provider";
}

export function markdown(s: Summary, tasks: TaskRecord[]): string {
  const lines = [
    `**${s.meta.agent} · ${s.meta.model}** · ${s.tasks} tasks (${s.meta.trials} trial${s.meta.trials === 1 ? "" : "s"}) · commit \`${s.meta.gitSha}\` · ${s.meta.startedAt.slice(0, 16).replace("T", " ")} UTC`,
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Task success | ${pct(s.successes, s.tasks)} (${s.successes}/${s.tasks})${s.errored ? `, of which ${s.errored} errored and counted as failures` : ""} |`,
    `| Constraint violations | ${s.violationTotal}${s.violationTotal ? ` (${Object.entries(s.violations).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""} |`,
    `| Avg tool calls per task | ${s.avgToolCalls.toFixed(1)} (model-initiated ${s.avgModelToolCalls.toFixed(1)}) |`,
    `| Avg user turns per task | ${s.avgUserTurns.toFixed(1)} |`,
    `| Models that served model turns (turns) | ${servedBy(tasks)} |`,
    `| Latency per model turn p50 / p95 | ${seconds(s.latencyMs.modelTurn)} |`,
    `| Latency per gate turn p50 / p95 | ${seconds(s.latencyMs.gateTurn)} |`,
    `| Latency per task p50 / p95 | ${seconds(s.latencyMs.task)} |`,
    `| Cost | ${s.cost ? `$${s.cost.totalUsd.toFixed(4)} total, $${s.cost.perTaskUsd.toFixed(5)} per task${s.cost.estimated ? ` (estimated at list prices, source: ${s.meta.pricing?.source ?? "none"})` : ""}` : "not reported by provider"} (${s.tokens.input.toLocaleString("en-US")} in, ${s.tokens.cached.toLocaleString("en-US")} of them cached / ${s.tokens.output.toLocaleString("en-US")} out tokens) |`,
    ...(s.rejectedRequests ? [`| Model requests ${provider(s, tasks)} rejected and Genie re-sent | ${s.rejectedRequests} (billed against the quota; their tokens are not in the counts above) |`] : []),
    "",
    "| Check | Pass rate |",
    "|---|---|",
    ...Object.entries(s.byKey).map(([k, v]) => `| ${k} | ${pct(v.pass, v.total)} (${v.pass}/${v.total}) |`),
  ];
  if (s.stopped) lines.splice(1, 0, "", `**Stopped early: ${s.stopped}.** These numbers cover the tasks that finished.`);
  const failures = tasks.filter((t) => !passed(t));
  if (failures.length) {
    lines.push("", "<details><summary>Failed tasks</summary>", "");
    for (const t of failures) {
      const why = [...t.checks.filter((c) => !c.pass).map((c) => `${c.key}${c.detail ? ` (${c.detail})` : ""}`), ...t.violations.map((v) => `${v.kind}: ${v.detail}`), ...(t.error ? [`error: ${t.error}`] : []), ...(!t.error && t.checks.length === 0 ? ["no checks (oracle error)"] : []), ...t.turns.flatMap((turn) => (turn.error ? [`turn error: ${turn.error}`] : []))];
      lines.push(`- #${t.intentId} (trial ${t.trial}) “${t.text}”: ${why.join("; ")}`);
    }
    lines.push("", "</details>");
  }
  return lines.join("\n");
}

/** Rewrites the block between the eval markers in README.md, if the markers exist. */
export function updateReadme(path: string, section: string, marker = "EVAL"): boolean {
  if (!existsSync(path)) return false;
  const [START, END] = [`<!-- ${marker}:START -->`, `<!-- ${marker}:END -->`];
  const text = readFileSync(path, "utf8");
  const a = text.indexOf(START);
  const b = text.indexOf(END);
  if (a < 0 || b < a) return false;
  writeFileSync(path, `${text.slice(0, a + START.length)}\n${section}\n${text.slice(b)}`);
  return true;
}
