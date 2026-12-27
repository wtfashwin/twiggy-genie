import { CITIES } from "@/core/constants";
import { getCatalogue } from "@/server/services/catalogue";
import { getConfig } from "@/server/config";
import { MCP_TOOL_TITLES, serverInstructions } from "@/server/mcp/server";

/** The /llms.txt text (llmstxt.org format). Every fact comes from code, so nothing drifts. */
export async function buildLlmsTxt(origin: string): Promise<string> {
  const { rules } = getConfig();
  const cat = await getCatalogue();
  const tools = Object.entries(MCP_TOOL_TITLES).map(([name, title]) => `- \`${name}\`: ${title}`);
  return `# Twiggy

> Twiggy is a food delivery service in ${CITIES.length} Indian cities. People order by chat, or an AI assistant orders for them over MCP, and the server enforces their diet, allergies and budget.

Cities: ${CITIES.join(", ")}. The menu has ${cat.restaurants.size} restaurants and ${cat.dishes.size} dishes. A restaurant delivers up to ${rules.deliveryRadiusKm} km from the delivery address. Orders above ₹${rules.highValueThresholdInr.toLocaleString("en-IN")} need a second yes.

## Connect an assistant

- MCP endpoint: ${origin}/mcp
- Transport: Streamable HTTP. Send \`POST ${origin}/mcp\` with \`Authorization: Bearer <token>\`.
- Send the headers \`Accept: application/json, text/event-stream\` and \`Content-Type: application/json\`. Replies then come as server-sent events: read the \`data:\` lines. A client that sends only \`Accept: application/json\`, or no Accept header, gets one plain JSON reply instead.
- First call, JSON-RPC: \`{"jsonrpc":"2.0","id":1,"method":"tools/list"}\`
- Without a valid token the server answers 401.

## Get a token

- Test token, no sign-up: \`POST ${origin}/api/eval/token\` with a JSON body like \`{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}\`. The answer is \`{"token":"twg_..."}\`. Diet is veg, jain, eggetarian or nonveg.
- A signed-in person makes a token in the app (the Connect page, after [sign up](${origin}/signup) or [log in](${origin}/login)). The token then orders for that person.

## Tools

Call \`tools/list\` for each tool's input schema.

${tools.join("\n")}

## Rules

${serverInstructions(rules)}

## Pages

- [Sign up](${origin}/signup)
- [Log in](${origin}/login)
- [Home](${origin}/)
`;
}
