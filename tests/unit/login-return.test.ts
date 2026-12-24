import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }) }));

import { loginPathFor } from "@/components/use-me";

describe("login page for a signed-out visitor", () => {
  it("carries the page they asked for, so login brings them back to it", () => {
    expect(loginPathFor("/connect")).toBe("/login?next=%2Fconnect");
    expect(loginPathFor("/orders")).toBe("/login?next=%2Forders");
    expect(loginPathFor("/profile?welcome=1")).toBe("/login?next=%2Fprofile%3Fwelcome%3D1");
  });

  it("never carries a path that would leave the site", () => {
    expect(loginPathFor("//evil.example/x")).toBe("/login");
    expect(loginPathFor("/\\evil.example")).toBe("/login");
    expect(loginPathFor("https://evil.example")).toBe("/login");
    expect(loginPathFor("")).toBe("/login");
  });
});
