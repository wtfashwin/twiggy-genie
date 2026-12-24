import { existsSync, readFileSync } from "node:fs";

import type { TaskRecord } from "./types";

export const QUOTA = "LLM_QUOTA_EXHAUSTED";
export const EXIT_QUOTA = 3;

/** The fields that must match for appended records to belong to the same run. */
export interface RunIdentity {
  suite: string;
  agent: string;
  model: string;
  gitSha: string;
  datasetSha256: string;
  maxUserTurns: number;
  trials: number;
}

/** Skips a line cut short by a crash mid-write, so the run can still resume. */
export const readJsonl = (path: string): TaskRecord[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as TaskRecord];
          } catch {
            return [];
          }
        })
    : [];

/** True for the server's quota code and for a provider's own daily-quota 429 (the bare agent), not a per-minute one. */
export function isQuota(error: unknown): boolean {
  const e = error as { code?: string; statusCode?: number; responseHeaders?: Record<string, string>; message?: string };
  if (e?.code === QUOTA) return true;
  // The SDK itself waits out a retry-after of 60 s or less, so a longer one means the daily limit.
  return e?.statusCode === 429 && (Number(e.responseHeaders?.["retry-after"]) > 60 || /per day|quota/i.test(e.message ?? ""));
}

/** A resumed run keeps writing the file, so only a README for a finished run may be replaced. */
export const writesReadme = (readme: boolean, stopped: string | undefined) => readme && !stopped;

/** One record per (intentId, trial): the latest one, ordered by intent then trial. */
export function latestRecords(tasks: TaskRecord[]): TaskRecord[] {
  const latest = new Map<string, TaskRecord>();
  for (const t of tasks) latest.set(`${t.intentId}:${t.trial}`, t);
  return [...latest.values()].sort((a, b) => a.intentId - b.intentId || a.trial - b.trial);
}

/** Jobs whose latest record is missing or errored. */
export function pendingJobs<J extends { intent: { id: number }; trial: number }>(jobs: J[], existing: TaskRecord[]): J[] {
  const done = new Set(latestRecords(existing).filter((t) => !t.error).map((t) => `${t.intentId}:${t.trial}`));
  return jobs.filter((j) => !done.has(`${j.intent.id}:${j.trial}`));
}

/** Throws unless the saved meta describes the same run, so resumed numbers stay comparable. */
export function checkResume(saved: RunIdentity | undefined, now: RunIdentity): void {
  if (!saved) throw new Error("--resume: the .meta.json next to the results file is missing");
  if (saved.gitSha.endsWith("-dirty") || now.gitSha.endsWith("-dirty")) throw new Error("--resume refused: the working tree is dirty, so the commit does not identify the code");
  for (const key of Object.keys(now) as (keyof RunIdentity)[]) {
    if (saved[key] !== now[key]) throw new Error(`--resume refused: ${key} was ${saved[key]}, now ${now[key]}`);
  }
}

/** Why no new task should start after this one, if any. */
export function stopReason(task: TaskRecord, minRequestsLeft: number): string | undefined {
  if (task.error === QUOTA) return "model quota exhausted";
  const left = task.turns.findLast((t) => t.requestsLeft !== undefined)?.requestsLeft;
  if (left !== undefined && left < minRequestsLeft) return `only ${left} requests left today (--min-requests-left ${minRequestsLeft})`;
}

/** Model requests a task made: one per step of each model turn (one when a record has no step count), plus the rejected ones Genie re-sent. Gate turns make none. */
export const requestsMade = (task: TaskRecord) => task.turns.reduce((n, t) => n + (t.path === "gate" ? 0 : (t.steps ?? 1)) + (t.rejectedRequests ?? 0), 0);

/** The client-side stop for a provider that reports no requests left. */
export function budgetReason(used: number, max: number | undefined): string | undefined {
  if (max !== undefined && used >= max) return `${used} requests made (--max-requests ${max})`;
}

/** Set when a model turn was served by a model other than the requested one, which would mislabel the run. */
export function wrongModel(task: TaskRecord, requested: string | undefined): string | undefined {
  if (!requested) return undefined;
  for (const t of task.turns) {
    if (t.path === "gate") continue;
    const other = (t.modelsUsed ?? (t.modelId ? [t.modelId] : [])).find((m) => m !== requested);
    if (other) return `served by ${other}, not the requested ${requested}`;
  }
}

/** An unset model is the server default, which is Groq. Groq allows about 2 requests a minute with these prompts, so more workers only wait. */
export const defaultConcurrency = (model: string | undefined) => (!model || model.startsWith("groq:") ? 1 : 3);

/** The command that continues a stopped run: the same arguments plus --resume. */
export function resumeCommand(argv: string[], file: string): string {
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--resume") i++;
    else if (!argv[i]!.startsWith("--resume=")) rest.push(argv[i]!);
  }
  return ["pnpm", "eval", ...rest, "--resume", file].join(" ");
}
