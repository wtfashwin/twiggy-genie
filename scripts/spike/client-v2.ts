// Compatibility probe: MCP TypeScript SDK v2 client against our /mcp.
// Usage: tsx scripts/spike/client-v2.ts <url> <token>
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [url, token] = process.argv.slice(2);
if (!url || !token) throw new Error("usage: client-v2.ts <url> <token>");

const client = new Client({ name: "spike-v2", version: "0.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
await client.connect(transport);
console.log("v2 instructions:", JSON.stringify(client.getInstructions()?.slice(0, 50)));
const { tools } = await client.listTools();
console.log("v2 tools:", tools.map((t) => ({ name: t.name, outputSchema: Boolean(t.outputSchema), annotations: t.annotations })));
const result = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } });
console.log("v2 call:", JSON.stringify(result.structuredContent), "isError:", result.isError ?? false);
await client.close();
