import { beforeAll, describe, expect, it, vi } from "vitest";

import { PRIVATE_PATHS } from "@/server/public-site";
import { MCP_TOOL_TITLES } from "@/server/mcp/server";

import { connect, mintToken, setupDb } from "./helpers";

const currentHeaders = new Headers({ host: "shop.example", "x-forwarded-proto": "https" });
vi.mock("next/headers", () => ({ headers: async () => currentHeaders }));
vi.mock("next/server", () => ({ connection: async () => {} }));

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
});

const get = async () => {
  const { GET } = await import("@/app/llms.txt/route");
  return GET(new Request("https://shop.example/llms.txt"));
};

describe("/llms.txt", () => {
  it("answers 200 as markdown in utf-8", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const text = await res.text();
    expect(text.startsWith("# Twiggy\n\n> ")).toBe(true);
    expect(text).toContain("\n## Tools\n");
  });

  it("names every tool the real MCP server lists, so a new tool cannot be left out", async () => {
    const client = await connect(await mintToken({ diet: "veg", city: "Bengaluru" }));
    const { tools } = await client.listTools();
    const text = await (await get()).text();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) expect(text, tool.name).toContain(`\`${tool.name}\`: ${tool.title}`);
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(MCP_TOOL_TITLES).sort());
    await client.close();
  });

  it("tells an agent the headers it must send, and where the tool schemas are", async () => {
    const text = await (await get()).text();
    expect(text).toContain("Accept: application/json, text/event-stream");
    expect(text).toContain("Content-Type: application/json");
    expect(text).toContain('"method":"tools/list"');
    expect(text).toContain("tools/list");
  });

  it("is not shared between hosts by a cache", async () => {
    expect((await get()).headers.get("cache-control")).toBe("no-store");
  });

  it("builds the MCP endpoint from the request origin and carries no secrets", async () => {
    const text = await (await get()).text();
    expect(text).toContain("https://shop.example/mcp");
    expect(text).toContain("/api/eval/token");
    expect(text).not.toMatch(/twg_[A-Za-z0-9]{10,}|twig-brown|localhost/);
    expect(text).toContain("Never place an order without that yes");
  });
});

describe("robots.txt and sitemap.xml", () => {
  it("robots allows the public pages, closes /api/ and signed-in pages, and points to the sitemap", async () => {
    const robots = (await import("@/app/robots")).default;
    const r = await robots();
    const rule = Array.isArray(r.rules) ? r.rules[0]! : r.rules;
    expect(rule.userAgent).toBe("*");
    expect(rule.allow).toContain("/");
    expect(rule.disallow).toEqual([...PRIVATE_PATHS]);
    expect(r.sitemap).toBe("https://shop.example/sitemap.xml");
  });

  it("a chained proxy host list uses the first host", async () => {
    const sitemap = (await import("@/app/sitemap")).default;
    const saved = currentHeaders.get("host");
    currentHeaders.set("x-forwarded-host", "a.example, b.example");
    const urls = (await sitemap()).map((e) => e.url);
    currentHeaders.delete("x-forwarded-host");
    expect(saved).toBe("shop.example");
    expect(urls[0]).toBe("https://a.example/");
  });

  it("the sitemap lists exactly the public pages, on the request origin", async () => {
    const sitemap = (await import("@/app/sitemap")).default;
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls).toEqual(["https://shop.example/", "https://shop.example/login", "https://shop.example/signup", "https://shop.example/llms.txt"]);
  });
});
