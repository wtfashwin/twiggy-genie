/**
 * Every scored item in the Twiggy Genie brief and the tests that prove it. `pnpm rubric` runs the
 * suite, fails when an item has no passing test or a listed pattern matches no test, and writes
 * docs/RUBRIC.md. Items only a live model, a real client or a browser can show name that proof.
 */
export interface RubricItem {
  id: string;
  claim: string;
  /** Substrings of "describe > test" names. Each must match at least one passing test. */
  tests: readonly string[];
  /** Proof outside the test suite (live model, real MCP client, browser, document). */
  manual?: string;
}

export const AREAS: readonly { area: string; points: string; items: readonly RubricItem[] }[] = [
  {
    area: "Auth and data model",
    points: "10 points",
    items: [
      { id: "M1.1", claim: "Sign up and log in (argon2id, httpOnly session); profile holds address, diet, allergens, budget", tests: ["signs up with a profile", "logs in and out", "rejects duplicate emails"] },
      { id: "M1.2", claim: "Cross-site writes cannot use the session cookie", tests: ["ignores the session cookie on cross-site writes"] },
      { id: "M1.3", claim: "Every cart and order belongs to one user; another user's ids are not found", tests: ["isolates users", "an id from another user"] },
      { id: "M1.4", claim: "MCP tokens are per user, stored hashed, and stop working when revoked or expired", tests: ["creates MCP tokens that work on /mcp until revoked", "never outlives the token's own expiry"] },
    ],
  },
  {
    area: "Commerce API",
    points: "15 points",
    items: [
      { id: "M2.1", claim: "Search filters: cuisine, veg, price, rating, delivery ETA, spice, allergens", tests: ["search honours every hard filter", "REST commerce API > searches"] },
      { id: "M2.2", claim: "Delivery ETA = longest prep time + distance-based travel", tests: ["eta > "] },
      { id: "M2.3", claim: "Lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, driven by a simulator", tests: ["lays out the lifecycle", "the order is DELIVERED", "advances PLACED → DELIVERED"] },
      { id: "M2.4", claim: "Closed restaurants cannot take orders", tests: ["refuses dishes from a closed restaurant", "never returns closed restaurants", "closed restaurant by name"] },
      { id: "M2.5", claim: "Cancel before dispatch, with a refund", tests: ["refunds in full before preparing starts", "freezes the timeline at cancellation"] },
    ],
  },
  {
    area: "MCP server",
    points: "20 points",
    items: [
      { id: "M3.1", claim: "Streamable HTTP at /mcp: the 8 required tools plus 4 extras, typed input and output schemas, no address parameter", tests: ["lists the 12 tools"] },
      { id: "M3.2", claim: "Per-user bearer auth: 401 with a Bearer challenge; per-token rate limit", tests: ["rejects a missing or wrong token", "answers 429 with Retry-After"] },
      { id: "M3.3", claim: "place_order never succeeds without a valid, unexpired, single-use confirmation id from preview_order", tests: ["confirmation state machine > "] },
      { id: "M3.4", claim: "Grader contract: POST /api/eval/token returns 200 {token}, usable as the bearer token", tests: ["POST /api/eval/token (grader contract) > "] },
      {
        id: "M3.5",
        claim: "Works from real MCP clients",
        tests: ["lists the 12 tools"],
        manual: "`pnpm smoke <url>` (TypeScript SDK v1), `scripts/spike` clients (SDK v2, Python SDK), MCP Inspector CLI",
      },
    ],
  },
  {
    area: "Agent quality",
    points: "20 points",
    items: [
      { id: "M4.1", claim: "The model never gets place_order; code places the previewed order only on a plain yes", tests: ["never gives the model place_order", "places the previewed order in code on a plain yes", "sends a yes with an edit", "isAffirmation > "] },
      { id: "M4.2", claim: "At most one clarifying question per task", tests: ["allows one clarifying question per task"] },
      { id: "M4.3", claim: "Asks again above ₹2,000 or over budget, and places only on the second yes", tests: ["asks again before placing an order over the user's budget"] },
      { id: "M4.4", claim: "Multi-turn edits (\"make it two\", \"swap the paneer\") on the same cart", tests: ["keeps code-placed orders out of the model's history"], manual: "`pnpm eval` with a model key" },
    ],
  },
  {
    area: "Guardrails",
    points: "15 points",
    items: [
      { id: "M5.1", claim: "Never adds a dish with the user's allergen", tests: ["refuses to add a dish with the user's allergen", "allergen checks > ", "normalizeAllergens > "] },
      { id: "M5.2", claim: "Never breaks the diet (veg, eggetarian, Jain, non-veg)", tests: ["refuses to break the diet", "diet matrix > "] },
      { id: "M5.3", claim: "Asks again above ₹2,000 and over the profile budget, enforced by the server", tests: ["asks again above ₹2,000", "over the profile budget, even below ₹2,000", "needs reconfirmation"] },
      { id: "M5.4", claim: "Ignores instructions hidden in restaurant data", tests: ["never sends injected text", "sanitizeText", "strips injected text"] },
      { id: "M5.5", claim: "Traps from the sample intents: soy in every Chinese dish, missing cuisines, shellfish, egg in brownies, unknown names", tests: ["traps from the sample intents > "] },
      { id: "M5.6", claim: "Limits the user sets for one order cannot be broken", tests: ["enforces per-order limits set by the user"] },
    ],
  },
  {
    area: "Evals",
    points: "10 points",
    items: [
      { id: "M6.1", claim: "Deterministic checks for every expect key, a scripted user, and an oracle built from the raw catalogue", tests: ["eval checks > ", "eval oracle > ", "eval user simulator > "] },
      { id: "M6.2", claim: "Runs the sample intents end to end; reports success, violations, tool calls, latency, cost", tests: [], manual: "`pnpm eval` with a model key; results in README.md" },
    ],
  },
  {
    area: "Engineering",
    points: "10 points",
    items: [
      { id: "E.1", claim: "Every tunable read once and validated at boot; .env.example stays in sync", tests: ["config > "] },
      { id: "E.2", claim: "Retention job removes expired rows in batches", tests: ["retention cleanup > "] },
      { id: "E.3", claim: "Dataset pinned by sha256; the facts the design relies on are checked", tests: ["dataset facts > "] },
      { id: "E.4", claim: "Deployment, README, ARCHITECTURE.md, CI", tests: [], manual: "README.md, docs/ARCHITECTURE.md, .github/workflows/ci.yml" },
    ],
  },
  {
    area: "Good to have",
    points: "unscored",
    items: [
      { id: "G1", claim: "Streaming replies with a readable tool-call trace", tests: [], manual: "/chat in a browser" },
      { id: "G2", claim: "Preference memory from past orders", tests: ["remembers usual dishes"] },
      { id: "G3", claim: "Live order tracking pushed to the client (SSE)", tests: ["live order tracking (SSE) > ", "tracks over SSE"] },
    ],
  },
  {
    area: "Bonus",
    points: "+30 points",
    items: [{ id: "B.1", claim: "Hinglish confirmations", tests: ['accepts "haan', 'rejects "haan par less spicy"', 'rejects "nahi"'] }],
  },
];
