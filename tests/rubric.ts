/**
 * Every scored item in the Twiggy Genie brief and the tests that prove it. `pnpm rubric` runs the
 * suite and writes docs/RUBRIC.md. It fails when a listed name matches no test, when a matched test
 * fails, or when an item has no proof. Items only a live model, a real client or a browser can show
 * name that proof in `manual`.
 */
export interface RubricItem {
  id: string;
  claim: string;
  /** Full test names ("describe > test"), or a describe block's name to include all of its tests. */
  tests: readonly string[];
  /** Proof outside the test suite (live model, real MCP client, browser, document). */
  manual?: string;
}

export const AREAS: readonly { area: string; points: string; items: readonly RubricItem[] }[] = [
  {
    area: "Auth and data model",
    points: "10 points",
    items: [
      {
        id: "M1.1",
        claim: "Sign up and log in: argon2id password hashes, httpOnly SameSite session cookie; profile holds address, diet, allergens and budget",
        tests: [
          "web auth > signs up with a profile, sets an httpOnly session cookie, and serves /api/me",
          "web auth > rejects duplicate emails, wrong passwords, and unknown localities",
          "web auth > logs in and out; a logged-out session no longer works",
        ],
      },
      { id: "M1.2", claim: "Cross-site writes cannot use the session cookie", tests: ["web auth > ignores the session cookie on cross-site writes"] },
      {
        id: "M1.3",
        claim: "Every cart and order belongs to one user; another user's ids are not found",
        tests: [
          "order lifecycle > advances PLACED → DELIVERED on the simulator clock, and isolates users",
          "confirmation state machine > rejects an empty cart preview, a forged id, and an id from another user",
        ],
      },
      {
        id: "M1.4",
        claim: "MCP tokens are per user, stored only as SHA-256 hashes, and stop working when revoked or expired",
        tests: ["web auth > creates MCP tokens that work on /mcp until revoked", "token cache > never outlives the token's own expiry"],
      },
      {
        id: "M1.5",
        claim: "A token handed to an AI client cannot mint tokens or change the profile (delivery address)",
        tests: ["web auth > refuses token management and profile edits made with an API token, but lets it read the profile"],
      },
    ],
  },
  {
    area: "Commerce API",
    points: "15 points",
    items: [
      {
        id: "M2.1",
        claim: "Search filters: cuisine, veg, price, rating, delivery ETA, spice, allergens",
        tests: [
          "search honours every hard filter > intent 1: spicy veg, no peanut, ≤₹300, ≤30 min in Bengaluru",
          "search honours every hard filter > cuisine and minimum restaurant rating",
          "search honours every hard filter > Jain and gluten-free leaves only Jain-friendly dishes without gluten",
          "caps written in the request text",
          "REST commerce API > searches, adds, previews, places, tracks over SSE, and cancels",
          "M2 search over REST and MCP",
          "M2 search: filters, cards and notes",
          "M2 quantity limit",
          "M2 round-3 rules",
          "M2 add_to_cart restaurant_id",
          "M2 stock lookup",
          "cart totals",
        ],
      },
      {
        id: "M2.2",
        claim: "Delivery ETA = longest prep time + distance-based travel",
        tests: ["eta", "M2 search: reach and ETA", "M2 search: same-city reach", "lifecycle floor", "M2 tool descriptions", "M2 ETA and menus"],
      },
      {
        id: "M2.3",
        claim: "Lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, driven by a simulator",
        tests: [
          "simulator",
          "order lifecycle > advances PLACED → DELIVERED on the simulator clock, and isolates users",
          "lifecycle timing",
          "M2 order view",
          "SSE and track_order agree",
          "order tracker times (M2 U1)",
          "tracker review fixes",
        ],
      },
      {
        id: "M2.4",
        claim: "Closed restaurants cannot take orders, including one that closes after the preview",
        tests: [
          "guardrails hold for any client > refuses dishes from a closed restaurant",
          "guardrails hold for any client > refuses to place the order if the restaurant closes after the preview",
          "search honours every hard filter > never returns closed restaurants for a food search",
          "traps from the sample intents > closed restaurant by name: shown as not orderable, with open alternatives",
          "closed restaurants",
          "cart panel and preview card (M2 U2, U3)",
        ],
      },
      {
        id: "M2.5",
        claim: "Cancel before dispatch: full refund before preparing, 50% while preparing, refused once out for delivery",
        tests: [
          "order lifecycle > refunds in full before preparing starts",
          "order lifecycle > refunds half while preparing, and refuses once the order is out for delivery",
          "simulator > freezes the timeline at cancellation",
          "cancel and refund",
          "refund",
          "orders page (M2 U2)",
          "stale messages go away",
        ],
      },
    ],
  },
  {
    area: "MCP server",
    points: "20 points",
    items: [
      {
        id: "M3.1",
        claim: "Streamable HTTP at /mcp: the 8 required tools plus 5 extras, typed input and output schemas, no address parameter",
        tests: ["MCP transport and auth > lists the 13 tools, each with typed input and output schemas and no address parameter"],
      },
      {
        id: "M3.2",
        claim: "Per-user bearer auth: 401 with a Bearer challenge; per-token rate limit",
        tests: [
          "MCP transport and auth > rejects a missing or wrong token with 401 and a plain Bearer challenge",
          "MCP transport and auth > answers 429 with Retry-After once a token exceeds its request budget",
        ],
      },
      {
        id: "M3.3",
        claim: "place_order never succeeds without a valid, unexpired, single-use confirmation id from preview_order for the same cart and profile",
        tests: ["confirmation state machine"],
      },
      { id: "M3.4", claim: "Grader contract: POST /api/eval/token returns 200 {token}, usable as the bearer token", tests: ["POST /api/eval/token (grader contract)"] },
      {
        id: "M3.5",
        claim: "Works from real MCP clients: the official TypeScript SDK clients, v2 and v1 (the smoke flow), in the MCP integration tests; the Python SDK and MCP Inspector checked by hand",
        tests: [
          "MCP transport and auth > lists the 13 tools, each with typed input and output schemas and no address parameter",
          "MCP transport and auth > the v1 TypeScript SDK client completes the smoke flow: token, 401, tools, guardrails, single-use confirmation",
        ],
        manual: "`pnpm smoke <url>` against a deployment (TypeScript SDK v1), `scripts/spike` clients (Python SDK), MCP Inspector CLI",
      },
    ],
  },
  {
    area: "Agent quality",
    points: "20 points",
    items: [
      {
        id: "M4.1",
        claim: "The model never gets place_order; code places the previewed order only on a plain yes",
        tests: [
          "Genie agent > offers the model only this turn's tools: never place_order, nor the profile and cart the context carries",
          "Genie agent > places the previewed order in code on a plain yes, without calling the model",
          "Genie agent > sends a yes with an edit, or a yes with no preview on screen, to the model",
          "Genie agent > answers a plain yes in code when the cart changed after the preview, and never says an order is being placed",
          "isAffirmation",
        ],
      },
      { id: "M4.2", claim: "At most one clarifying question per task", tests: ["Genie agent > allows one clarifying question per task, then removes ask_user"] },
      {
        id: "M4.3",
        claim: "Asks again above ₹2,000 or over budget, and places only on the second yes",
        tests: [
          "Genie agent > asks again before placing an order over the user's budget, and places it on the second yes",
          "Genie agent > asks again before placing an order above ₹2,000, and places it on the second yes",
        ],
      },
      {
        id: "M4.4",
        claim: "Multi-turn edits (\"make it two\", \"swap the paneer\"): the server side is tested (an edit voids the open preview); the model's handling needs a live model",
        tests: ["confirmation state machine > voids the confirmation when the cart changes after the preview"],
        manual: "`pnpm eval --suite scenarios` (8 scripted dialogues, evals/scenarios.ts) and /chat, with a model key",
      },
    ],
  },
  {
    area: "Guardrails",
    points: "15 points",
    items: [
      {
        id: "M5.1",
        claim: "Never adds a dish with the user's allergen",
        tests: [
          "guardrails hold for any client > refuses to add a dish with the user's allergen, and offers safe alternatives",
          "allergen checks",
          "untracked allergens, matched by dish name",
          "exclude_allergens the data does not track",
          "guardrails hold for any client > an allergen the data does not track (matched by dish name)",
          "normalizeAllergens",
        ],
      },
      {
        id: "M5.2",
        claim: "Never breaks the diet (veg, eggetarian, Jain, non-veg)",
        tests: ["guardrails hold for any client > refuses to break the diet: egg dishes for a vegetarian, non-Jain dishes for a Jain user", "diet matrix"],
      },
      {
        id: "M5.3",
        claim: "Asks again above ₹2,000 and over the profile budget, enforced by the server",
        tests: [
          "confirmation state machine > asks again above ₹2,000, and the flag cannot skip the first ask",
          "confirmation state machine > asks again when the order is over the profile budget, even below ₹2,000",
          "confirmation state machine > tells an external agent to stop and ask before it sets reconfirmed=true",
          "pricing > needs reconfirmation strictly above ₹2,000",
          "pricing > needs reconfirmation over the profile budget (intent 5: ₹1,840 vs ₹400)",
        ],
      },
      {
        id: "M5.4",
        claim: "Ignores instructions hidden in restaurant data, without stripping ordinary text",
        tests: [
          "guardrails hold for any client > never sends restaurant descriptions or injected text from any tool",
          "menus > strips injected text and flags it",
          "sanitizeText on the real dataset",
          "sanitizeText on paraphrased attacks",
        ],
      },
      { id: "M5.5", claim: "Traps from the sample intents: soy in every Chinese dish, missing cuisines, shellfish, egg in brownies, unknown names", tests: ["traps from the sample intents"] },
      { id: "M5.6", claim: "Limits the user sets for one order cannot be broken", tests: ["guardrails hold for any client > enforces per-order limits set by the user"] },
    ],
  },
  {
    area: "Evals",
    points: "10 points",
    items: [
      { id: "M6.1", claim: "Deterministic checks for every expect key, a scripted user, and an oracle built from the raw catalogue", tests: ["eval checks", "eval oracle", "eval user simulator", "eval scenarios"] },
      { id: "M6.2", claim: "Runs the sample intents and the multi-turn scenarios end to end; reports success, violations, tool calls, latency, cost", tests: [], manual: "`pnpm eval` and `pnpm eval --suite scenarios` with a model key; results in README.md" },
    ],
  },
  {
    area: "Engineering",
    points: "10 points",
    items: [
      { id: "E.1", claim: "Every tunable read once and validated at boot; .env.example stays in sync", tests: ["config"] },
      { id: "E.2", claim: "Retention job removes expired rows in batches", tests: ["retention cleanup"] },
      { id: "E.3", claim: "Dataset pinned by sha256; the facts the design relies on are checked", tests: ["dataset facts"] },
      { id: "E.4", claim: "Deployment, README, ARCHITECTURE.md, CI", tests: [], manual: "README.md, docs/ARCHITECTURE.md, .github/workflows/ci.yml" },
    ],
  },
  {
    area: "Good to have",
    points: "unscored",
    items: [
      {
        id: "G1",
        claim: "Streaming replies with a readable tool-call trace: each call streams as its input, then its result with timing and any guardrail refusal",
        tests: ["Genie agent > streams model tool calls through MCP as a readable trace, where the profile guardrails refuse unsafe dishes"],
        manual: "/chat in a browser",
      },
      {
        id: "G2",
        claim: "Preference memory from past orders",
        tests: ["order lifecycle > remembers usual dishes from past orders, skips cancelled ones, and flags ones it can no longer deliver (G2)"],
      },
      {
        id: "G3",
        claim: "Live order tracking pushed to the client (SSE)",
        tests: ["live order tracking (SSE)", "REST commerce API > searches, adds, previews, places, tracks over SSE, and cancels"],
      },
    ],
  },
  {
    area: "Bonus",
    points: "+30 points",
    items: [
      {
        id: "B.1",
        claim: "Hinglish: confirmations and requests (\"haan kar do\", \"kuch teekha 250 ke andar\")",
        tests: [
          'isAffirmation > accepts "haan kar do"',
          'isAffirmation > accepts "theek hai"',
          'isAffirmation > rejects "haan par less spicy"',
          'isAffirmation > rejects "nahi"',
          "caps written in the request text > kuch teekha 250 ke andar, 45 min mein",
        ],
      },
      {
        id: "B.2",
        claim: "Voice ordering: speech in and out in the browser, English or Hindi; a spoken Hindi yes passes the same code gate",
        tests: ["isAffirmation in Devanagari (Hindi voice input)", "isAffirmation with words it cannot read"],
        manual: "/chat in Chrome: the Speak button, the Voice language menu and Read replies aloud",
      },
      {
        id: "B.3",
        claim: "Suggestions by time of day: up to three safe dishes for the user's local hour, within budget, from open restaurants that deliver",
        tests: ["suggestions by time of day", "suggestions over REST"],
        manual: "/chat: an empty chat offers the dish ideas as one-tap requests",
      },
    ],
  },
];
