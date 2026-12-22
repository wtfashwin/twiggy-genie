import { beforeAll, describe, expect, it } from "vitest";

import { setupDb } from "./helpers";
import { GET } from "@/app/api/search/index/route";

beforeAll(async () => {
  await setupDb();
});

describe("GET /api/search/index", () => {
  it("answers 401 without a session", async () => {
    const res = await GET(new Request("http://twiggy.test/api/search/index"), undefined as never);
    expect(res.status).toBe(401);
  });
});
