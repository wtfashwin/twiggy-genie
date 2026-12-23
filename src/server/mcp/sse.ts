/** The JSON-RPC responses inside an SSE body: notifications and empty data lines dropped. */
export function sseResponses(text: string): unknown[] {
  const messages = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((payload) => payload !== "")
    .map((payload) => JSON.parse(payload) as { method?: unknown });
  return messages.filter((m) => m.method === undefined);
}
