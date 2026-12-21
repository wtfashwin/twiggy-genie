/**
 * Per-tool latency and throughput of a running server as MCP clients (v1 SDK) see it, one order per
 * round: search, menu, add, view, preview, place, track. Each client runs its rounds in order; with
 * more than one client they run at the same time, so the throughput line measures concurrent load.
 * Two warm-up rounds per client are not recorded. Prints p50, p95 and max per tool in milliseconds,
 * then tool calls per second over the recorded rounds.
 *
 *   pnpm bench [url] [rounds] [clients]      # defaults: http://localhost:3000, 50, 1
 *
 * Every client takes a test token from /api/eval/token, one per 25 rounds. With many clients, raise
 * RATE_LIMIT_EVAL_TOKEN_IP on the server under test.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const rounds = Number(process.argv[3] ?? 50);
const clients = Number(process.argv[4] ?? 1);
if (!(Number.isInteger(rounds) && rounds > 0 && Number.isInteger(clients) && clients > 0)) throw new Error("rounds and clients must be positive integers");
/** Seven calls per round; a fresh test user every 25 rounds stays under the default 240/min token limit. */
const ROUNDS_PER_USER = 25;
const WARMUP_ROUNDS = 2;

const samples = new Map<string, number[]>();

async function connect(): Promise<Client> {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "nonveg", allergens: [], city: "Bengaluru" }),
  });
  if (!res.ok) throw new Error(`POST /api/eval/token answered ${res.status}: ${await res.text()}`);
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: "twiggy-bench", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

async function timed<T>(client: Client, record: boolean, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const started = performance.now();
  const res = await client.callTool({ name, arguments: args });
  const ms = performance.now() - started;
  if (res.isError) throw new Error(`${name} failed: ${JSON.stringify(res.content)}`);
  if (record) {
    if (!samples.has(name)) samples.set(name, []);
    samples.get(name)!.push(ms);
  }
  return res.structuredContent as T;
}

async function round(client: Client, record: boolean): Promise<void> {
  type Hits = { results: { restaurant_id: string; matching_dishes: { dish_id: string }[] }[] };
  const { results } = await timed<Hits>(client, record, "search_restaurants", { query: "paneer" });
  await timed(client, record, "get_menu", { restaurant_id: results[0]!.restaurant_id });
  await timed(client, record, "add_to_cart", { dish_id: results[0]!.matching_dishes[0]!.dish_id, replace_cart: true });
  await timed(client, record, "view_cart");
  const { confirmation_id } = await timed<{ confirmation_id: string }>(client, record, "preview_order");
  await timed(client, record, "place_order", { confirmation_id });
  await timed(client, record, "track_order");
}

/** One client's recorded rounds, with a fresh test user every ROUNDS_PER_USER rounds. */
async function run(client: Client): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if (i > 0 && i % ROUNDS_PER_USER === 0) {
      await client.close();
      client = await connect();
    }
    await round(client, true);
  }
  await client.close();
}

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;

async function main(): Promise<void> {
  const pool = await Promise.all(Array.from({ length: clients }, connect));
  for (let i = 0; i < WARMUP_ROUNDS; i++) await Promise.all(pool.map((c) => round(c, false)));
  const started = performance.now();
  await Promise.all(pool.map(run));
  const seconds = (performance.now() - started) / 1000;
  console.log(`${rounds} rounds x ${clients} client(s) against ${base}\n\ntool                 p50 ms   p95 ms   max ms`);
  let calls = 0;
  for (const [name, ms] of samples) {
    const sorted = [...ms].sort((a, b) => a - b);
    calls += sorted.length;
    console.log(`${name.padEnd(20)} ${pct(sorted, 50).toFixed(1).padStart(6)}   ${pct(sorted, 95).toFixed(1).padStart(6)}   ${sorted.at(-1)!.toFixed(1).padStart(6)}`);
  }
  console.log(`\n${calls} tool calls in ${seconds.toFixed(1)} s: ${(calls / seconds).toFixed(0)} calls/s`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
