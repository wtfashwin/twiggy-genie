/**
 * Per-tool latency of a running server as one MCP client (v1 SDK) sees it, one order per round:
 * search, menu, add, view, preview, place, track. Sequential, so it measures request latency, not
 * throughput. Two warm-up rounds are not recorded. Prints p50, p95 and max per tool in milliseconds.
 *
 *   pnpm bench [url] [rounds]      # defaults: http://localhost:3000, 50
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const rounds = Number(process.argv[3] ?? 50);
/** Seven calls per round; a fresh test user every 25 rounds stays under the default 240/min token limit. */
const ROUNDS_PER_USER = 25;
const WARMUP_ROUNDS = 2;

const samples = new Map<string, number[]>();
let recording = false;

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

async function timed<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const started = performance.now();
  const res = await client.callTool({ name, arguments: args });
  const ms = performance.now() - started;
  if (res.isError) throw new Error(`${name} failed: ${JSON.stringify(res.content)}`);
  if (recording) samples.set(name, [...(samples.get(name) ?? []), ms]);
  return res.structuredContent as T;
}

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;

async function main(): Promise<void> {
  let client = await connect();
  for (let i = -WARMUP_ROUNDS; i < rounds; i++) {
    recording = i >= 0;
    if (i > 0 && i % ROUNDS_PER_USER === 0) {
      await client.close();
      client = await connect();
    }
    type Hits = { results: { restaurant_id: string; matching_dishes: { dish_id: string }[] }[] };
    const { results } = await timed<Hits>(client, "search_restaurants", { query: "paneer" });
    await timed(client, "get_menu", { restaurant_id: results[0]!.restaurant_id });
    await timed(client, "add_to_cart", { dish_id: results[0]!.matching_dishes[0]!.dish_id, replace_cart: true });
    await timed(client, "view_cart");
    const { confirmation_id } = await timed<{ confirmation_id: string }>(client, "preview_order");
    await timed(client, "place_order", { confirmation_id });
    await timed(client, "track_order");
  }
  await client.close();
  console.log(`${rounds} rounds against ${base}\n\ntool                 p50 ms   p95 ms   max ms`);
  for (const [name, ms] of samples) {
    const sorted = [...ms].sort((a, b) => a - b);
    console.log(`${name.padEnd(20)} ${pct(sorted, 50).toFixed(1).padStart(6)}   ${pct(sorted, 95).toFixed(1).padStart(6)}   ${sorted.at(-1)!.toFixed(1).padStart(6)}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
