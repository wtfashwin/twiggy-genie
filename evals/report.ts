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

function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

export function summarize(meta: RunMeta, tasks: TaskRecord[]) {
  const done = tasks.filter((t) => !t.error);
  const turns = done.flatMap((t) => t.turns);
  const keys = new Map<string, { pass: number; total: number }>();
  for (const t of done) {
    for (const c of t.checks) {
      const k = keys.get(c.key) ?? { pass: 0, total: 0 };
      k.total += 1;
      if (c.pass) k.pass += 1;
      keys.set(c.key, k);
    }
  }
  const violations = new Map<Violation["kind"], number>();
  for (const t of done) for (const v of t.violations) violations.set(v.kind, (violations.get(v.kind) ?? 0) + 1);
  const modelToolCalls = (t: TaskRecord) => t.turns.reduce((n, turn) => n + turn.tools.filter((x) => !x.byApp).length, 0);
  const allToolCalls = (t: TaskRecord) => t.turns.reduce((n, turn) => n + turn.tools.length, 0);
  const costOf = (t: TaskRecord) =>
    t.turns.reduce((sum, turn) => {
      if (turn.costUsd !== undefined) return sum + turn.costUsd;
      if (meta.pricing && turn.inputTokens !== undefined && turn.outputTokens !== undefined) return sum + turnCostUsd(turn, meta.pricing);
      return sum;
    }, 0);
  const costKnown = turns.length > 0 && turns.every((t) => t.costUsd !== undefined || t.path === "gate" || (meta.pricing && t.inputTokens !== undefined));
  const taskLatency = done.map((t) => t.turns.reduce((s, x) => s + x.latencyMs, 0));
  const totalCost = done.reduce((s, t) => s + costOf(t), 0);
  return {
    meta,
    tasks: tasks.length,
    errored: tasks.length - done.length,
    successRate: done.length ? done.filter((t) => t.success).length / done.length : 0,
    successes: done.filter((t) => t.success).length,
    byKey: Object.fromEntries([...keys].map(([k, v]) => [k, { ...v, rate: v.pass / v.total }])),
    violations: Object.fromEntries(violations),
    violationTotal: [...violations.values()].reduce((a, b) => a + b, 0),
    avgToolCalls: done.length ? done.reduce((s, t) => s + allToolCalls(t), 0) / done.length : 0,
    avgModelToolCalls: done.length ? done.reduce((s, t) => s + modelToolCalls(t), 0) / done.length : 0,
    avgUserTurns: done.length ? turns.length / done.length : 0,
    latencyMs: {
      turnP50: Math.round(quantile(turns.map((t) => t.latencyMs), 0.5)),
      turnP95: Math.round(quantile(turns.map((t) => t.latencyMs), 0.95)),
      taskP50: Math.round(quantile(taskLatency, 0.5)),
      taskP95: Math.round(quantile(taskLatency, 0.95)),
    },
    cost: costKnown ? { totalUsd: totalCost, perTaskUsd: done.length ? totalCost / done.length : 0, estimated: turns.some((t) => t.costUsd === undefined && t.path !== "gate") } : undefined,
    tokens: {
      input: turns.reduce((s, t) => s + (t.inputTokens ?? 0), 0),
      cached: turns.reduce((s, t) => s + (t.cachedInputTokens ?? 0), 0),
      output: turns.reduce((s, t) => s + (t.outputTokens ?? 0), 0),
    },
  };
}

export type Summary = ReturnType<typeof summarize>;

export function markdown(s: Summary, tasks: TaskRecord[]): string {
  const lines = [
    `**${s.meta.agent} · ${s.meta.model}** · ${s.tasks} tasks (${s.meta.trials} trial${s.meta.trials === 1 ? "" : "s"}) · commit \`${s.meta.gitSha}\` · ${s.meta.startedAt.slice(0, 16).replace("T", " ")} UTC`,
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Task success | ${pct(s.successes, s.tasks - s.errored)} (${s.successes}/${s.tasks - s.errored})${s.errored ? `, ${s.errored} errored` : ""} |`,
    `| Constraint violations | ${s.violationTotal}${s.violationTotal ? ` (${Object.entries(s.violations).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""} |`,
    `| Avg tool calls per task | ${s.avgToolCalls.toFixed(1)} (model-initiated ${s.avgModelToolCalls.toFixed(1)}) |`,
    `| Avg user turns per task | ${s.avgUserTurns.toFixed(1)} |`,
    `| Latency per turn p50 / p95 | ${(s.latencyMs.turnP50 / 1000).toFixed(1)} s / ${(s.latencyMs.turnP95 / 1000).toFixed(1)} s |`,
    `| Latency per task p50 / p95 | ${(s.latencyMs.taskP50 / 1000).toFixed(1)} s / ${(s.latencyMs.taskP95 / 1000).toFixed(1)} s |`,
    `| Cost | ${s.cost ? `$${s.cost.totalUsd.toFixed(4)} total, $${s.cost.perTaskUsd.toFixed(5)} per task${s.cost.estimated ? " (at Groq on-demand prices; free tier, $0 spent)" : ""}` : "not reported by provider"} (${s.tokens.input.toLocaleString("en-US")} in, ${s.tokens.cached.toLocaleString("en-US")} of them cached / ${s.tokens.output.toLocaleString("en-US")} out tokens) |`,
    "",
    "| Check | Pass rate |",
    "|---|---|",
    ...Object.entries(s.byKey).map(([k, v]) => `| ${k} | ${pct(v.pass, v.total)} (${v.pass}/${v.total}) |`),
  ];
  const failures = tasks.filter((t) => !t.success);
  if (failures.length) {
    lines.push("", "<details><summary>Failed tasks</summary>", "");
    for (const t of failures) {
      const why = [...t.checks.filter((c) => !c.pass).map((c) => `${c.key}${c.detail ? ` (${c.detail})` : ""}`), ...t.violations.map((v) => `${v.kind}: ${v.detail}`), ...(t.error ? [`error: ${t.error}`] : []), ...t.turns.flatMap((turn) => (turn.error ? [`turn error: ${turn.error}`] : []))];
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
