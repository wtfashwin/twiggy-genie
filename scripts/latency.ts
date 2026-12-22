/**
 * Warm, single-client latency of everything a running server exposes: each MCP tool, each REST endpoint,
 * the first live-tracking event and each page, called in the order a user would call them. Two warm-up
 * samples are not recorded. Prints p50, p95 and max per call in milliseconds; p95 needs about 100 samples
 * to rest on more than one or two slow calls.
 *
 *   pnpm latency [url] [samples]      # defaults: http://localhost:3000, 100
 *
 * Every sample signs up a user and places and cancels two orders, so run it on a local or scratch server
 * started with the per-IP and per-token limits raised, for example RATE_LIMIT_SIGNUP_IP, RATE_LIMIT_LOGIN_IP,
 * RATE_LIMIT_LOGIN_EMAIL, RATE_LIMIT_EVAL_TOKEN_IP and RATE_LIMIT_MCP_TOKEN set to 100000/1m. Test addresses use
 * LATENCY_MAIL_DOMAIN (default gmail.com); set it to another domain with a mail server if you prefer.
 */
import { randomUUID } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const samples = Number(process.argv[3] ?? 100);
if (!(Number.isInteger(samples) && samples > 0)) throw new Error("samples must be a positive integer");
const WARMUP = 2;
// Sign-up refuses a domain that cannot receive mail, so test addresses need a real one. No mail is ever sent.
const MAIL_DOMAIN = process.env.LATENCY_MAIL_DOMAIN ?? "gmail.com";
const PROFILE = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const PAGES = ["/", "/login", "/signup", "/chat", "/orders", "/profile", "/connect"];

type Hits = { results: { restaurant_id: string; matching_dishes: { dish_id: string }[] }[] };
const times = new Map<string, number[]>();
let recording = false;
let cookie = "";

async function time<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const value = await fn();
  if (recording) {
    if (!times.has(name)) times.set(name, []);
    times.get(name)!.push(performance.now() - started);
  }
  return value;
}

/** One REST call with the session cookie; the timed span includes reading the whole body. */
function http<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  return time(`${method} ${path.replace(/R\d{3}|D\d{4}|[a-z]{3}_\w+|[0-9a-f-]{36}/g, ":id").replace(/\?.*/, "")}`, async () => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", cookie, origin: new URL(base).origin },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return (res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as T;
  });
}

/** From the request to the first live-tracking event. The stream is closed after the timed span; on an error the script exits. */
async function firstEvent(orderId: string): Promise<void> {
  const reader = await time("GET /api/orders/:id/events (first event)", async () => {
    const res = await fetch(`${base}/api/orders/${orderId}/events`, { headers: { cookie } });
    if (!res.ok || !res.body) throw new Error(`tracking stream answered ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (let seen = ""; !seen.includes("event:"); ) {
      const { value, done } = await reader.read();
      if (done) throw new Error("tracking stream ended before its first event");
      seen += decoder.decode(value, { stream: true });
    }
    return reader;
  });
  await reader.cancel();
}

function tool<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  return time(`mcp ${name}`, async () => {
    const res = await client.callTool({ name, arguments: args });
    if (res.isError) throw new Error(`${name} failed: ${JSON.stringify(res.content)}`);
    return res.structuredContent as T;
  });
}

/** The web app's calls, signed in with a session cookie. */
async function web(): Promise<void> {
  const email = `latency-${randomUUID()}@${MAIL_DOMAIN}`;
  const password = "a long password";
  await http("POST", "/api/auth/signup", { name: "Latency", email, password });
  await http("POST", "/api/auth/login", { email, password });
  await http("GET", "/api/me");
  await http("GET", "/api/profile");
  await http("PUT", "/api/profile", PROFILE);
  const { results } = await http<Hits>("GET", "/api/restaurants?q=paneer");
  const restaurant = results[0]!.restaurant_id;
  const dish = results[0]!.matching_dishes[0]!.dish_id;
  await http("GET", `/api/restaurants/${restaurant}/menu`);
  await http("POST", "/api/cart/items", { dish_id: dish, replace_cart: true });
  await http("PATCH", `/api/cart/items/${dish}`, { quantity: 2 });
  await http("GET", "/api/cart");
  const { confirmation_id } = await http<{ confirmation_id: string }>("POST", "/api/checkout/preview");
  const { order_id } = await http<{ order_id: string }>("POST", "/api/orders", { confirmation_id });
  await http("GET", "/api/orders");
  await http("GET", `/api/orders/${order_id}`);
  await firstEvent(order_id);
  await http("POST", `/api/orders/${order_id}/cancel`, {});
  await http("DELETE", "/api/cart");
  await http("GET", `/api/suggestions?hour=${new Date().getHours()}`);
  const { id } = await http<{ id: string }>("POST", "/api/tokens", { label: "latency" });
  await http("GET", "/api/tokens");
  await http("DELETE", `/api/tokens/${id}`);
  for (const page of PAGES) {
    await time(`page ${page}`, async () => {
      const res = await fetch(base + page, { headers: { cookie } });
      if (!res.ok || res.redirected) throw new Error(`page ${page} answered ${res.status}${res.redirected ? ` via a redirect to ${res.url}` : ""}`);
      return res.text();
    });
  }
  await http("POST", "/api/auth/logout");
  await http("GET", "/api/health");
}

/** An AI client's calls over MCP with a test token. */
async function mcp(): Promise<void> {
  const { token } = await http<{ token: string }>("POST", "/api/eval/token", PROFILE);
  const client = new Client({ name: "twiggy-latency", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  // The initialize request and the initialized notification: two HTTP exchanges.
  await time("mcp connect (initialize)", () => client.connect(transport));
  const { results } = await tool<Hits>(client, "search_restaurants", { query: "paneer" });
  const dish = results[0]!.matching_dishes[0]!.dish_id;
  await tool(client, "get_menu", { restaurant_id: results[0]!.restaurant_id });
  await tool(client, "add_to_cart", { dish_id: dish, replace_cart: true });
  await tool(client, "update_cart_item", { dish_id: dish, quantity: 2 });
  await tool(client, "view_cart");
  await tool(client, "set_cart_constraints", { max_total_inr: 5000 });
  await tool(client, "get_profile");
  const { confirmation_id } = await tool<{ confirmation_id: string }>(client, "preview_order");
  const { order_id } = await tool<{ order_id: string }>(client, "place_order", { confirmation_id });
  await tool(client, "track_order", { order_id });
  await tool(client, "cancel_order", { order_id });
  await tool(client, "clear_cart");
  await client.close();
}

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;

async function main(): Promise<void> {
  for (let i = 0; i < WARMUP + samples; i++) {
    recording = i >= WARMUP;
    cookie = "";
    await web();
    await mcp();
  }
  console.log(`${samples} samples, one client, against ${base}\n\n${"call".padEnd(44)} p50 ms   p95 ms   max ms`);
  for (const [name, ms] of times) {
    const sorted = [...ms].sort((a, b) => a - b);
    console.log(`${name.padEnd(44)} ${pct(sorted, 50).toFixed(1).padStart(6)}   ${pct(sorted, 95).toFixed(1).padStart(6)}   ${sorted.at(-1)!.toFixed(1).padStart(6)}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
