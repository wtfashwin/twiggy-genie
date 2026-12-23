import { describe, expect, it } from "vitest";

import { LIFECYCLE, MIN_DELIVERY_MINUTES } from "@/core/simulator";

describe("lifecycle floor", () => {
  it("MIN_DELIVERY_MINUTES equals the lifecycle length minus one", () => {
    expect(MIN_DELIVERY_MINUTES).toBe(LIFECYCLE.length - 1);
  });
});
