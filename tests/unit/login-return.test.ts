import { afterEach, describe, expect, it, vi } from "vitest";

// No DOM here: effects run at once, and the router records where it was sent.
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), useEffect: (fn: () => void) => void fn() }));
const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
const apiMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/api", () => ({ api: apiMock, ApiError: class extends Error {} }));

import { loginPathFor, useLeaveIfSignedIn } from "@/components/use-me";

describe("login page for a signed-out visitor", () => {
  it("carries the page they asked for, so login brings them back to it", () => {
    expect(loginPathFor("/connect")).toBe("/login?next=%2Fconnect");
    expect(loginPathFor("/orders")).toBe("/login?next=%2Forders");
    expect(loginPathFor("/profile?welcome=1#food")).toBe("/login?next=%2Fprofile%3Fwelcome%3D1%23food");
  });

  it("never carries a path that would leave the site", () => {
    expect(loginPathFor("//evil.example/x")).toBe("/login");
    expect(loginPathFor("/\\evil.example")).toBe("/login");
    expect(loginPathFor("https://evil.example")).toBe("/login");
    expect(loginPathFor("")).toBe("/login");
  });
});

describe("login and sign-up pages for someone already signed in", () => {
  const visit = (search: string) => vi.stubGlobal("window", { location: { search } });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  afterEach(() => {
    vi.unstubAllGlobals();
    replace.mockReset();
    apiMock.mockReset();
  });

  it("goes straight on to the page in ?next=", async () => {
    visit("?next=%2Fconnect");
    apiMock.mockResolvedValue({});
    useLeaveIfSignedIn();
    await settle();
    expect(replace).toHaveBeenCalledWith("/connect");
  });

  it("goes to Genie when there is no ?next=, or when it points off the site", async () => {
    apiMock.mockResolvedValue({});
    visit("");
    useLeaveIfSignedIn();
    visit("?next=%2F%2Fevil.example");
    useLeaveIfSignedIn();
    await settle();
    expect(replace.mock.calls).toEqual([["/chat"], ["/chat"]]);
  });

  it("keeps the form for a signed-out visitor or when the check fails", async () => {
    visit("?next=%2Fconnect");
    apiMock.mockRejectedValue(new Error("Sign in first."));
    useLeaveIfSignedIn();
    await settle();
    expect(replace).not.toHaveBeenCalled();
  });
});
