# Run the evals

Run the automatic tests of Genie against a running server and read the results.

## In this article

- [Prerequisites](#prerequisites)
- [Run the sample requests](#run-the-sample-requests)
- [Run the multi-turn chats](#run-the-multi-turn-chats)
- [Resume a stopped run](#resume-a-stopped-run)
- [Test a generic agent](#test-a-generic-agent)
- [Options](#options)

## Prerequisites

- Twiggy running, for example `pnpm dev` at `http://localhost:3000`. See [Run locally](../quickstart/run-locally.md).
- A model key set in `.env.local`. See [Configure AI models](configure-ai-models.md).
- `EVAL_RUNNER_KEY` set in `.env.local` (at least 16 characters). The runner sends it as `x-eval-key` so test users can use Genie.

## Run the sample requests

1. Run:

   ```bash
   pnpm eval
   ```

   Expected result: the runner makes a test user per request, runs the 40 sample requests, and prints a summary table.

2. Open the newest file in `evals/results/`.

   Expected result: a Markdown report, plus a `.jsonl` log, named by start time.

To point at another server, set `TWIGGY_URL` or pass `--base-url`.

## Run the multi-turn chats

1. Run:

   ```bash
   pnpm eval --suite scenarios
   ```

   Expected result: the scripted chats run and a report is written to `evals/results/`.

## Resume a stopped run

A run stops starting new tasks when the model's daily quota runs out, or when fewer than `--min-requests-left` (default 8) requests remain today. Running tasks finish, the summary is written, the resume command is printed, and the exit code is 3.

1. Run the printed command, for example:

   ```bash
   pnpm eval --resume evals/results/<run>.jsonl
   ```

   Expected result: only errored or missing tasks run, and the file is appended to.

Resume needs the same suite, agent, model, commit, dataset, trials and max turns, and a clean git tree.

## Test a generic agent

1. Run:

   ```bash
   pnpm eval --agent bare --model openrouter:<model>
   ```

   Expected result: a plain agent drives `/mcp` the way a third-party client would.

## Options

| Option | Meaning |
|---|---|
| `--suite intents\|scenarios` | Which suite to run. |
| `--agent genie\|bare` | Genie's chat, or a generic agent on `/mcp`. |
| `--model provider:model` | The model. |
| `--intents all\|1-10\|1,4,7` | Which sample requests. |
| `--trials N` | Runs per task. |
| `--concurrency N` | Parallel tasks. Default 1 for `groq:` models, otherwise 3. |
| `--max-turns N` | Turn limit per task. |
| `--base-url URL` | The server to test. |
| `--readme` | Write the result blocks in the README. Only a finished run rewrites them. |
| `--min-requests-left N` | Stop when fewer requests remain today. Default 8. |
| `--max-requests N` | Stop after N model requests in this run. |
| `--resume FILE` | Resume a stopped run. |

A turn that hits the step limit or deadline is recorded as a failed turn and not retried. Whether a request can be fulfilled at all is decided from the raw catalogue, not from Twiggy's search.

## Next steps

- [How evals work](../concepts/evals.md)
- [Eval log](../EVAL_LOG.md)
- [Configure AI models](configure-ai-models.md)
