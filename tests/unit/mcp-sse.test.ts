import { describe, expect, it } from "vitest";

import { sseResponses } from "@/server/mcp/sse";

describe("sseResponses", () => {
  it("skips empty data lines and notifications", () => {
    const text = 'data: \n\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n';
    expect(sseResponses(text)).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);
  });
});
