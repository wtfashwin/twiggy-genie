// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The router records where the visitor was sent.
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const replace = router.replace;
vi.mock("next/navigation", () => ({ useRouter: () => router }));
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
  const visit = (search: string) => window.history.replaceState({}, "", `/login${search}`);
  const settle = () => act(async () => undefined);
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    replace.mockReset();
    apiMock.mockReset();
  });

  it("goes straight on to the page in ?next=", async () => {
    visit("?next=%2Fconnect");
    apiMock.mockResolvedValue({});
    renderHook(useLeaveIfSignedIn);
    await settle();
    expect(replace).toHaveBeenCalledWith("/connect");
  });

  it("goes to Genie when there is no ?next=, or when it points off the site", async () => {
    apiMock.mockResolvedValue({});
    visit("");
    renderHook(useLeaveIfSignedIn);
    visit("?next=%2F%2Fevil.example");
    renderHook(useLeaveIfSignedIn);
    await settle();
    expect(replace.mock.calls).toEqual([["/chat"], ["/chat"]]);
  });

  it("keeps the form for a signed-out visitor or when the check fails", async () => {
    visit("?next=%2Fconnect");
    apiMock.mockRejectedValue(new Error("Sign in first."));
    renderHook(useLeaveIfSignedIn);
    await settle();
    expect(replace).not.toHaveBeenCalled();
  });
});
