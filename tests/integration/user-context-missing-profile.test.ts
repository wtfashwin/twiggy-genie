import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { getDb } from "@/server/db/client";
import { loadUserContext } from "@/server/services/context";

import { setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

describe("loadUserContext", () => {
  it("refuses an account that has no profile, and tells the agent what the user must do", async () => {
    const db = await getDb();
    const error = await loadUserContext(db, randomUUID()).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "PROFILE_MISSING" });
    expect((error as { hint?: string }).hint).toMatch(/profile/i);
  });
});
