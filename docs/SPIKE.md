# Day 0 spike: MCP SDK v2 on a Next.js route

Date: 2026-12-21. Goal: prove that one `/mcp` endpoint built on the MCP TypeScript SDK v2 serves every client the graders might use, before we build anything on top of it.

## Setup

- `@modelcontextprotocol/server` 2.6.0 `createMcpHandler(factory)`, mounted in `src/app/mcp/route.ts` on Next.js 16.5.3 (Node runtime).
- The route verifies `Authorization: Bearer <token>` itself, then calls `handler.fetch(request, { authInfo })`. The per-request factory reads the user id from `authInfo` and never from tool input.
- Missing or wrong token: HTTP 401 with `WWW-Authenticate: Bearer` and no OAuth discovery metadata.
- One dummy tool, `ping`, with a zod input schema, a zod output schema, annotations, and server `instructions`.

## Results (local dev server)

| Client | Protocol revision negotiated | tools/list | tools/call | outputSchema, annotations, instructions |
|---|---|---|---|---|
| TypeScript SDK v1 1.32.3 | 2025-11-25 (stateless legacy path) | pass | pass | pass |
| TypeScript SDK v2 2.6.0 | 2026-07-28 (modern path) | pass | pass | pass |
| Python SDK 2.4.0 | 2025-11-25 | pass | pass | pass |
| Python SDK 1.30.0 | 2025-11-25 | pass | pass | pass |
| MCP Inspector CLI 2.20.0 | (not shown by the CLI) | pass | pass | pass |

Reproduce with `scripts/spike/client-v1.ts`, `scripts/spike/client-v2.ts`, `scripts/spike/client_py.py` and the Inspector CLI command in [the REST API reference](reference/rest-api.md#test-token).

## Decisions taken from the spike

1. Keep SDK v2. `createMcpHandler` serves 2025-era clients through its default stateless legacy fallback, so no fallback to SDK 1.x or `mcp-handler` is needed.
2. Tool schemas avoid nullable unions (`type: ["string","null"]`). The Inspector flags them as less portable, because Gemini-style function declarations accept a single `type` only. Optional fields are omitted instead of set to null.
3. The package is ESM (`"type": "module"`), so scripts can use top-level await under `tsx`.

## Still open

- Repeat the client matrix against the Vercel production domain once the deployment exists.
