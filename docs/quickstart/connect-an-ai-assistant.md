# Connect an AI assistant

Connect Claude Code, Claude Desktop, Cursor or MCP Inspector to Twiggy's MCP server.

## In this article

- [Prerequisites](#prerequisites)
- [Claude Code](#claude-code)
- [Claude Desktop](#claude-desktop)
- [Cursor](#cursor)
- [MCP Inspector](#mcp-inspector)
- [Check that it works](#check-that-it-works)

## Prerequisites

- A token. Get one in [Get a test token](get-a-test-token.md), or sign up and make one on the **Connect an AI** page (`/connect`). That page fills in each snippet below with your token.
- The MCP address: `https://twig-brown.vercel.app/mcp` for the live site, or `http://localhost:3000/mcp` locally.

Every client sends the token as `Authorization: Bearer <token>`.

## Claude Code

1. Run:

   ```bash
   claude mcp add --transport http twiggy https://twig-brown.vercel.app/mcp --header "Authorization: Bearer $TOKEN"
   ```

   Expected result: Claude Code lists `twiggy` among its MCP servers.

## Claude Desktop

Claude Desktop connects through `mcp-remote`, which needs Node.js installed.

1. Open `claude_desktop_config.json`.
2. Add this server. Replace `<token>` with your token.

   ```json
   {
     "mcpServers": {
       "twiggy": {
         "command": "npx",
         "args": ["-y", "mcp-remote", "https://twig-brown.vercel.app/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
         "env": { "TWIGGY_AUTH": "Bearer <token>" }
       }
     }
   }
   ```

3. Restart Claude Desktop.

   Expected result: the Twiggy tools appear in the tools list.

## Cursor

1. Open `~/.cursor/mcp.json`.
2. Add this server. Replace `<token>` with your token.

   ```json
   {
     "mcpServers": {
       "twiggy": {
         "url": "https://twig-brown.vercel.app/mcp",
         "headers": { "Authorization": "Bearer <token>" }
       }
     }
   }
   ```

   Expected result: Cursor shows `twiggy` with its tools. The server publishes no OAuth setup, so Cursor keeps sending the token you gave it.

## MCP Inspector

1. Run the command-line version:

   ```bash
   npx -y @modelcontextprotocol/inspector --cli --transport http \
     --server-url https://twig-brown.vercel.app/mcp \
     --header "Authorization: Bearer $TOKEN" --method tools/list
   ```

   Expected result: a JSON list of 18 tools.

For the window version, run `npx -y @modelcontextprotocol/inspector`. Set Transport to Streamable HTTP, the URL to the MCP address, and add the header `Authorization` with the value `Bearer <token>`.

## Check that it works

1. Ask your assistant: "Find me a vegetarian dish under ₹300."

   Expected result: it calls `search_restaurants` and shows dishes that are safe for the profile behind your token.

2. Ask it to order one.

   Expected result: it calls `add_to_cart` and `preview_order`, shows a summary, and waits for your yes before `place_order`.

## Troubleshooting

| Symptom | Cause |
|---|---|
| 401 | The token is missing, malformed, expired or revoked. |
| 429 | More than 240 calls a minute on one token. Wait for `Retry-After`. |
| Tool result with `isError` | A refusal. Read its text. See [Limits and errors](../reference/limits-and-errors.md). |

## Next steps

- [Order food with Genie](../tutorials/order-food-with-genie.md)
- [MCP tools reference](../reference/mcp-tools.md)
- [Confirmation flow](../concepts/confirmation-flow.md)
