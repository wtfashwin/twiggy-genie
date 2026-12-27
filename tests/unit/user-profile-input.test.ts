import { describe, expect, it } from "vitest";

import { CITIES } from "@/core/constants";
import { normalizeProfile } from "@/server/services/users";

describe("normalizeProfile", () => {
  it("refuses a diet that does not exist and names the diets that do", () => {
    const bad = "carnivore";
    let caught: unknown;
    try {
      normalizeProfile({ diet: bad, city: CITIES[0] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "INVALID_INPUT" });
    expect((caught as Error).message).toContain(bad);
    expect((caught as { hint?: string }).hint).toMatch(/veg/);
  });
});
