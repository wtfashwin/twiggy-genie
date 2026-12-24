/**
 * Twiggy eval runner.
 *
 *   pnpm eval [--suite intents|scenarios] [--agent genie|bare] [--model provider:model]
 *             [--intents all|1-10|1,4,7] [--trials 1] [--concurrency 1|3] [--max-turns 5]
 *             [--base-url http://localhost:3100] [--readme]
 *             [--min-requests-left 8] [--max-requests N] [--resume evals/results/<run>.jsonl]
 *
 * --concurrency defaults to 1 for groq: models (8K tokens a minute fits about 2 requests a minute) and 3 otherwise.
 * When the model quota runs out, or fewer than --min-requests-left requests remain today, no new task starts,
 * running tasks finish, the summary is written, the resume command is printed and the exit code is 3.
 * --max-requests N does the same after N model requests in this run, for providers that report no requests left.
 * Requests left come only from x-ratelimit-remaining-requests; a provider that sends only a daily header
 * (x-ratelimit-remaining-requests-day) is not read yet, so use --max-requests with it.
 * A run stops, with its summary, when a model other than --model serves a turn. A model the server does not allow is a fatal error.
 * A fatal error also stops new tasks; the summary of the tasks that finished is always written, with the stop reason.
 * Errored tasks count as failures in the success rate. A task with no checks is an oracle error, never a pass.
 * --resume appends to that file, re-runs only errored or missing tasks, and needs the same suite, agent,
 * model, commit, dataset, trials and max-turns, on a clean tree.
 *
 * Each task mints a fresh test user from its profile (POST /api/eval/token), runs the
 * conversation against the live server, and checks the tool trace. `intents` are the 40 sample
 * intents with a scripted user; `scenarios` are fixed multi-turn dialogues (evals/scenarios.ts),
 * also judged on the final cart and order.
 */
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { catalogueFromDataset } from "@/core/catalogue";
import { DATASET_SHA256 } from "@/core/constants";
import { loadDataset } from "@/server/dataset";

import { evaluate } from "./checks";
import { bareSession, genieSession, HttpError, mintToken } from "./drivers";
import { Facts, orderFeasible } from "./oracle";
import { markdown, summarize, updateReadme, type Pricing, type RunMeta } from "./report";
import { budgetReason, checkResume, defaultConcurrency, EXIT_QUOTA, latestRecords, pendingJobs, isQuota, QUOTA, readJsonl, requestsMade, resumeCommand, stopReason, wrongModel, writesReadme, type RunIdentity } from "./resume";
import { buildScenarios, readState, scenarioChecks, scriptedText, type Scenario } from "./scenarios";
import { nextUserMessage } from "./simulator";
import type { Intent, Session, TaskRecord, TurnRecord } from "./types";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const { values: args } = parseArgs({
  options: {
    suite: { type: "string", default: "intents" },
    agent: { type: "string", default: "genie" },
    model: { type: "string" },
    intents: { type: "string", default: "all" },
    trials: { type: "string", default: "1" },
    concurrency: { type: "string" },
    "max-turns": { type: "string", default: "5" },
    "base-url": { type: "string", default: process.env.TWIGGY_URL ?? "http://localhost:3000" },
    readme: { type: "boolean", default: false },
    "min-requests-left": { type: "string", default: "8" },
    "max-requests": { type: "string" },
    resume: { type: "string" },
  },
});

const agent = args.agent === "bare" ? "bare" : "genie";
const base = args["base-url"]!.replace(/\/$/, "");
const trials = Number(args.trials);
const maxTurns = Number(args["max-turns"]);
const model = args.model ?? process.env.MODEL_ID;
if (agent === "bare" && !model) throw new Error("--model provider:model is required for --agent bare (or set MODEL_ID)");

function pick(all: Intent[], spec: string): Intent[] {
  if (spec === "all") return all;
  const ids = new Set<number>();
  for (const part of spec.split(",")) {
    const [a, b] = part.split("-").map(Number);
    for (let i = a!; i <= (b ?? a!); i++) ids.add(i);
  }
  return all.filter((i) => ids.has(i.id));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Setup problems (no LLM key, no eval key, bad token) fail every task the same way, so they stop the run. */

const fatal = (error: unknown) => error instanceof HttpError && ["LLM_UNAVAILABLE", "FORBIDDEN", "UNAUTHORIZED", "MODEL_NOT_ALLOWED"].includes(error.code ?? "");

/** Retries rate limits and transient server errors. */
async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (fatal(error) || isQuota(error)) throw error;
      const transient = error instanceof HttpError ? error.status === 429 || error.status >= 500 : /rate|429|timeout|ECONNRESET|overloaded/i.test(String(error));
      if (!transient || attempt >= 4) throw error;
      await sleep(2 ** attempt * 1500 + Math.random() * 500);
    }
  }
}

async function runTask(intent: Intent, trial: number, facts: Facts, scenario?: Scenario): Promise<TaskRecord> {
  const turns: TurnRecord[] = [];
  const feasible = scenario ? undefined : orderFeasible(intent, facts);
  let session: Session | undefined;
  const failed = (error: string): TaskRecord => ({ intentId: intent.id, trial, text: intent.text, turns, checks: [], violations: [], success: false, orderPlaced: false, feasible, error });
  try {
    const token = await retrying(() => mintToken(base, intent));
    session = agent === "genie" ? genieSession(base, token, { model, evalKey: process.env.EVAL_RUNNER_KEY }) : await bareSession(base, token, model!);
    let next: { text: string; act: TurnRecord["act"] } = scenario ? scenario.turns[0]! : { text: intent.text, act: "request" };
    for (;;) {
      const s = session;
      const turn = await retrying(() => s.send(next.text, next.act));
      turns.push(turn);
      if (turn.errorCode === QUOTA) return failed(QUOTA);
      if (scenario) {
        const scripted = scenario.turns[turns.length];
        if (turn.error || !scripted) break;
        next = { text: scriptedText(scripted, turns), act: scripted.act };
        continue;
      }
      const after = nextUserMessage(intent, turns, maxTurns);
      if (after.done) break;
      next = after;
    }
    const result = evaluate(intent, turns, facts, feasible);
    if (scenario) {
      const extra = scenarioChecks(scenario, await readState(base, token), turns);
      result.checks.push(...extra);
      result.success &&= extra.every((c) => c.pass);
    }
    // A turn that failed is not a clean success, even if the goals were met before it.
    result.success &&= !turns.some((t) => t.error);
    return { intentId: intent.id, trial, text: intent.text, turns, ...result, feasible };
  } catch (error) {
    if (fatal(error)) throw error;
    return failed(isQuota(error) ? QUOTA : String(error).slice(0, 300));
  } finally {
    await session?.close();
  }
}

async function main() {
  const ds = await loadDataset();
  const cat = catalogueFromDataset(ds.restaurants, ds.dishes);
  const facts = Facts.load();
  if (args.suite !== "intents" && args.suite !== "scenarios") throw new Error(`--suite must be intents or scenarios, not ${args.suite}`);
  const scenarios = args.suite === "scenarios" ? buildScenarios(cat) : [];
  const intents = pick(scenarios.length ? scenarios.map((s) => s.intent) : ds.intents, args.intents!);
  let gitSha = "unknown";
  try {
    // Result files are untracked output, so they must not make the tree look dirty.
    gitSha = execSync("git rev-parse --short HEAD").toString().trim() + (execSync("git status --porcelain -- . ':!evals/results'").toString().trim() ? "-dirty" : "");
  } catch {}
  const pricingTable = JSON.parse(readFileSync(new URL("./pricing.json", import.meta.url), "utf8")) as { models: Record<string, Pricing> };
  const modelLabel = model ?? "server default";
  const meta: RunMeta = {
    agent,
    model: modelLabel,
    baseUrl: base,
    gitSha,
    datasetSha256: DATASET_SHA256,
    startedAt: new Date().toISOString(),
    trials,
    maxUserTurns: maxTurns,
  };
  mkdirSync("evals/results", { recursive: true });
  const stem = args.resume ? args.resume.replace(/\.jsonl$/, "") : `evals/results/${meta.startedAt.replace(/[:.]/g, "-")}-${args.suite}-${agent}-${modelLabel.replace(/[^a-z0-9.-]+/gi, "_")}`;
  const identity: RunIdentity = { suite: args.suite, agent, model: modelLabel, gitSha, datasetSha256: DATASET_SHA256, maxUserTurns: maxTurns, trials };
  if (args.resume) {
    const metaPath = `${stem}.meta.json`;
    checkResume(existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, "utf8")) as RunIdentity) : undefined, identity);
  } else writeFileSync(`${stem}.meta.json`, JSON.stringify(identity, null, 2));
  const history = args.resume ? readJsonl(`${stem}.jsonl`) : [];
  // Rewrite without any half-written last line, which a new record would otherwise be glued to.
  if (history.length) writeFileSync(`${stem}.jsonl`, history.map((t) => `${JSON.stringify(t)}\n`).join(""));
  const allJobs = intents.flatMap((intent) => Array.from({ length: trials }, (_, t) => ({ intent, trial: t + 1 })));
  const jobs = pendingJobs(allJobs, history);
  console.log(`Running ${jobs.length} of ${allJobs.length} tasks (${agent}, ${modelLabel}) against ${base}`);

  const minLeft = Number(args["min-requests-left"]);
  const maxRequests = args["max-requests"] === undefined ? undefined : Number(args["max-requests"]);
  if (maxRequests !== undefined && !(Number.isInteger(maxRequests) && maxRequests > 0)) throw new Error(`--max-requests must be a whole number above 0, got "${args["max-requests"]}"`);
  let requests = 0;
  const concurrency = args.concurrency ? Number(args.concurrency) : defaultConcurrency(model);
  const tasks = [...history];
  let stopped: string | undefined;
  let crash: unknown;
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length && !stopped) {
      const job = jobs[cursor++]!;
      const task = await runTask(job.intent, job.trial, facts, scenarios.find((s) => s.intent.id === job.intent.id));
      tasks.push(task);
      requests += requestsMade(task);
      stopped ??= stopReason(task, minLeft) ?? budgetReason(requests, maxRequests) ?? wrongModel(task, model);
      appendFileSync(`${stem}.jsonl`, `${JSON.stringify(task)}\n`);
      const mark = task.error ? "ERR " : task.success ? "PASS" : "FAIL";
      const why =
        task.error ??
        [...task.checks.filter((c) => !c.pass).map((c) => c.key), ...task.violations.map((v) => v.kind), ...task.turns.flatMap((t) => (t.error ? [`turn error: ${t.error}`] : []))].join(", ");
      console.log(`${mark} #${String(task.intentId).padStart(2)} t${task.trial} ${task.turns.length} turns ${why ? `· ${why}` : ""}`);
    }
  };
  // A fatal error stops the other workers too, and the tasks that finished are still summarised.
  await Promise.all(
    Array.from({ length: concurrency }, () =>
      worker().catch((error: unknown) => {
        crash ??= error;
        stopped ??= `fatal error: ${String(error instanceof HttpError ? error.body : error).slice(0, 200)}`;
      }),
    ),
  );
  const latest = latestRecords(tasks);

  // Priced by the model that served the turns, which wrongModel stops a run from letting differ from --model.
  const priced = latest.flatMap((t) => t.turns).find((t) => t.path !== "gate" && t.modelId)?.modelId ?? model;
  const pricing = priced ? pricingTable.models[priced] : undefined;
  const summary = summarize(pricing ? { ...meta, pricing } : meta, latest, stopped);
  const md = markdown(summary, latest);
  writeFileSync(`${stem}.summary.json`, JSON.stringify(summary, null, 2));
  writeFileSync(`${stem}.md`, `${md}\n`);
  console.log(`\n${md}\n\nWrote ${stem}.{jsonl,summary.json,md}`);
  const marker = scenarios.length ? "SCENARIOS" : "EVAL";
  if (writesReadme(args.readme, stopped) && updateReadme("README.md", md, marker)) console.log(`Updated README.md ${marker} block`);
  if (stopped) console.log(`\nStopped early: ${stopped}. Resume with:\n  ${resumeCommand(process.argv.slice(2), `${stem}.jsonl`)}`);
  if (crash) throw crash;
  if (stopped) process.exit(EXIT_QUOTA);
}

main().catch((error) => {
  const hint: Record<string, string> = {
    LLM_UNAVAILABLE: "Set a model key (for example OPENROUTER_API_KEY) on the server.",
    MODEL_NOT_ALLOWED: "Add the model to GENIE_ALLOWED_MODELS on the server, or pick an allowed one.",
    FORBIDDEN: "Put the server's EVAL_RUNNER_KEY in .env.local for the runner.",
  };
  console.error(fatal(error) ? `Stopped: ${(error as HttpError).body}\n${hint[(error as HttpError).code!] ?? ""}`.trim() : error);
  process.exit(1);
});
