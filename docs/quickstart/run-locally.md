# Run Twiggy locally

Run the whole app on your computer with an embedded database.

## Prerequisites

- Node 24 (the version CI uses) and pnpm.
- Optional, for Genie: one AI model key, or a local Ollama server.

## Steps

1. Install the packages:

   ```bash
   pnpm install
   ```

   Expected result: the install finishes with no errors.

2. Create the local database and load the restaurants:

   ```bash
   pnpm db:setup
   ```

   Expected result: it uses PGlite (a Postgres that runs inside the app), applies the migrations and loads the 120 restaurants and 3,000 dishes. With `DATABASE_URL` unset, PGlite stores its files under `.data/pglite`.

3. Add a model key so Genie can answer. Create `.env.local` with one key:

   ```bash
   GROQ_API_KEY=<your key>
   ```

   A local model through Ollama also works: set `OLLAMA_BASE_URL`. Without a key, the REST API and MCP server still work, but chat does not. [`.env.example`](../../.env.example) lists every setting with its default.

4. Start the app:

   ```bash
   pnpm dev
   ```

   Expected result: the app serves at http://localhost:3000.

5. Open http://localhost:3000/signup and make an account. Then open `/chat`.

   Expected result: the chat page opens with suggestions for the time of day.

## Run the tests

```bash
pnpm check
```

It runs the type check, the linter, every test and the rubric check. The rubric check proves each scored item of the brief with a passing test and rewrites [docs/RUBRIC.md](../RUBRIC.md).

## Check a running server

```bash
pnpm smoke http://localhost:3000
```

It runs an end-to-end check with an MCP client and prints PASS lines.

## Next steps

- [Get a test token](get-a-test-token.md)
- [Configure AI models](../how-to/configure-ai-models.md)
- [Run with Docker](../how-to/run-with-docker.md)
