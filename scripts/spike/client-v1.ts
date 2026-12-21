// Compatibility probe: legacy MCP TypeScript SDK v1 client against our /mcp.
// Usage: tsx scripts/spike/client-v1.ts <url> <token>
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [url, token] = process.argv.slice(2);
if (!url || !token) throw new Error("usage: client-v1.ts <url> <token>");

const client = new Client({ name: "spike-v1", version: "0.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
await client.connect(transport);
console.log("v1 protocol:", transport.protocolVersion ?? "(not exposed)");
console.log("v1 instructions:", JSON.stringify(client.getInstructions()?.slice(0, 50)));
const { tools } = await client.listTools();
console.log("v1 tools:", tools.map((t) => ({ name: t.name, outputSchema: Boolean(t.outputSchema), annotations: t.annotations })));
const result = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } });
console.log("v1 call:", JSON.stringify(result.structuredContent), "isError:", result.isError ?? false);
await client.close();
