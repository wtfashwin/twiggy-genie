import { describe, expect, it } from "vitest";

import { CITIES, DIETS } from "@/core/constants";
import { normalizeProfile } from "@/server/services/users";

describe("normalizeProfile", () => {
  it("refuses a diet that does not exist and names the diets that do", () => {
    const bad = "carnivore";
    expect(DIETS).not.toContain(bad);
    const attempt = () => normalizeProfile({ diet: bad, city: CITIES[0] });
    expect(attempt).toThrow(bad);
    expect(attempt).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    const hint = (() => {
      try {
        attempt();
      } catch (error) {
        return (error as { hint?: string }).hint ?? "";
      }
      return "";
    })();
    for (const diet of DIETS) expect(hint).toContain(diet);
  });
});
