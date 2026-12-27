import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INTERNAL_ERROR } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { HTTP_STATUS, type ErrorCode } from "@/server/errors";
import { serveMcp } from "@/server/mcp/handler";
import { verifyApiToken } from "@/server/services/tokens";

import { call, connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

const INTERNAL: ErrorCode = "INTERNAL";
const [city] = CITIES;

beforeAll(async () => {
  await setupDb();
});

/** A client for a caller the server knows by id but that sent no site address, as an in-process caller may. */
async function connectWithoutOrigin(token: string): Promise<Client> {
  const { userId } = (await verifyApiToken(token))!;
  const transport = new StreamableHTTPClientTransport(new URL("http://twiggy.test/mcp"), {
    fetch: (input, init) => serveMcp(new Request(input, init), { userId, client: "in-process-test" }),
  });
  const client = new Client({ name: "twiggy-tests", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

describe("cart limits that name an allergen Twiggy does not track", () => {
  it("are refused, naming the allergen, and nothing is saved", async () => {
    const client = await connect(await mintToken({ diet: "veg", city }));
    const unknown = "unobtainium";
    const error = await expectError(client, "set_cart_constraints", { exclude_allergens: [unknown] });
    expect(error.code).toBe("INVALID_INPUT");
    expect(error.message).toContain(unknown);
    const cart = await expectOk<{ constraints: { exclude_allergens?: string[] } }>(client, "view_cart");
    expect(JSON.stringify(cart.constraints)).not.toContain(unknown);
  });
});

describe("group links for a caller without a site address", () => {
  it("cannot get a join link, and is told why", async () => {
    const token = await mintToken({ diet: "nonveg", city });
    const hosted = await connect(token);
    const started = await call(hosted, "start_group_order", {});
    expect(started.ok).toBe(true);

    const anonymous = await connectWithoutOrigin(token);
    const shared = await call(anonymous, "share_group_order", {});
    expect(shared.ok).toBe(false);
    expect(shared).toMatchObject({ ok: false, error: { code: INTERNAL } });

    const revoked = await call(anonymous, "share_group_order", { revoke_only: true });
    expect(revoked.ok).toBe(true);
  });

  it("cannot start a group, and is told why", async () => {
    const anonymous = await connectWithoutOrigin(await mintToken({ diet: "nonveg", city }));
    const out = await call(anonymous, "start_group_order", {});
    expect(out.ok).toBe(false);
    expect(out).toMatchObject({ ok: false, error: { code: INTERNAL } });
  });
});

describe("callers the server cannot fully identify", () => {
  const listTools = () =>
    new Request("http://twiggy.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  it("is served as the generic api client in the tool-call log when it names none", async () => {
    const token = await mintToken({ diet: "veg", city });
    const { userId } = (await verifyApiToken(token))!;
    const telemetry = await import("@/server/services/telemetry");
    const log = vi.spyOn(telemetry, "logToolCall").mockImplementation(() => undefined);
    const transport = new StreamableHTTPClientTransport(new URL("http://twiggy.test/mcp"), {
      fetch: (input, init) => serveMcp(new Request(input, init), { userId, client: undefined as never }),
    });
    const client = new Client({ name: "twiggy-tests", version: "1.0.0" });
    await client.connect(transport);
    await expectOk(client, "view_cart");
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ userId, tool: "view_cart", client: "api" }));
    log.mockRestore();
  });

  it("is refused when no user is attached to the request", async () => {
    const log = vi.spyOn(await import("@/server/services/telemetry"), "logToolCall").mockImplementation(() => undefined);
    const response = await serveMcp(listTools(), { userId: undefined as never, client: "x" });
    const body = (await response.json()) as { error?: { code: number }; result?: unknown };
    expect(response.status).toBe(HTTP_STATUS.INTERNAL);
    expect(body.error?.code).toBe(INTERNAL_ERROR);
    expect(body.result).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
