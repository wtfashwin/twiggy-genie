// @vitest-environment happy-dom
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace } };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { focusWhen, useFocusWhen, useRefocusOnClose } from "@/components/use-focus";
import { loginPathFor, useLeaveIfSignedIn, useMe, type Me } from "@/components/use-me";

import { apiError, deferred, fakeApi } from "./support/fake-api";
import { me as makeMe } from "./support/fixtures";
import { routeExists } from "./support/routes";

const setLocation = (pathname: string, search = "", hash = "") => window.history.pushState({}, "", `${pathname}${search}${hash}`);
beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  setLocation("/somewhere");
});

describe("focus helpers", () => {
  it("focusWhen focuses a node only when the condition holds", () => {
    const node = { focus: vi.fn() };
    focusWhen(node, false);
    focusWhen(null, true);
    focusWhen(undefined, true);
    expect(node.focus).not.toHaveBeenCalled();
    focusWhen(node, "yes");
    expect(node.focus).toHaveBeenCalledTimes(1);
  });

  it("useFocusWhen takes focus each time the condition turns true", () => {
    const Probe = ({ when }: { when: unknown }) => <button ref={useFocusWhen<HTMLButtonElement>(when)} />;
    const view = render(<Probe when={false} />);
    expect(document.activeElement).toBe(document.body);
    view.rerender(<Probe when="problem" />);
    expect(document.activeElement).toBe(screen.getByRole("button"));
  });

  it("useRefocusOnClose returns focus to the opener only after the group closes", () => {
    const Probe = ({ open }: { open: boolean }) => <button ref={useRefocusOnClose<HTMLButtonElement>(open)} />;
    const view = render(<Probe open={false} />);
    view.rerender(<Probe open />);
    expect(document.activeElement).toBe(document.body);
    view.rerender(<Probe open={false} />);
    expect(document.activeElement).toBe(screen.getByRole("button"));
  });
});

describe("login path for a signed-out visitor", () => {
  it("carries a path on this site as next, so login brings them back", () => {
    const here = "/group/abc?x=1#top";
    expect(loginPathFor(here)).toContain(`next=${encodeURIComponent(here)}`);
    expect(routeExists(loginPathFor(here))).toBe(true);
  });

  it("sends a foreign address to a plain login page", () => {
    expect(loginPathFor("https://elsewhere.example/")).toBe(loginPathFor("//elsewhere.example"));
    expect(loginPathFor("https://elsewhere.example/")).not.toContain("next=");
  });
});

const signedIn: Me = makeMe();
const signedOut = () => apiError(401, "UNAUTHENTICATED", "Sign in");

describe("signed-in user hook", () => {
  it("is undefined while loading, then the account", async () => {
    const wait = deferred<Me>();
    vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": () => wait.promise }) as never);
    const { result } = renderHook(() => useMe());
    expect(result.current.me).toBeUndefined();
    await act(async () => wait.resolve(signedIn));
    expect(result.current.me).toEqual(signedIn);
    expect(result.current.failed).toBe(false);
  });

  it("signed out: sends the visitor to login carrying where they were", async () => {
    setLocation("/orders", "?a=1", "#b");
    vi.mocked(api).mockRejectedValue(signedOut());
    const { result } = renderHook(() => useMe());
    await waitFor(() => expect(result.current.me).toBeNull());
    expect(nav.replace).toHaveBeenCalledWith(loginPathFor("/orders?a=1#b"));
  });

  it("signed out on a page that allows it: stays put", async () => {
    vi.mocked(api).mockRejectedValue(signedOut());
    const { result } = renderHook(() => useMe({ optional: true }));
    await waitFor(() => expect(result.current.me).toBeNull());
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("another failure is reported as failed, and reload tries again", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useMe());
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(nav.replace).not.toHaveBeenCalled();
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.me).toEqual(signedIn));
    expect(result.current.failed).toBe(false);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("an answer that arrives after the page is gone changes nothing", async () => {
    const late = deferred<Me>();
    vi.mocked(api).mockReturnValue(late.promise as never);
    let renders = 0;
    const { unmount } = renderHook(() => {
      renders++;
      return useMe();
    });
    unmount();
    const before = renders;
    await act(async () => late.resolve(signedIn));
    expect(renders).toBe(before);
  });

  it("a failure that arrives after the page is gone does not redirect", async () => {
    const late = deferred<Me>();
    vi.mocked(api).mockReturnValue(late.promise as never);
    const { unmount } = renderHook(() => useMe());
    unmount();
    await act(async () => late.reject(signedOut()));
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("leave when already signed in", () => {
  it("goes to the page named in ?next=", async () => {
    const target = "/group/xyz";
    setLocation("/login", `?next=${encodeURIComponent(target)}`);
    vi.mocked(api).mockResolvedValue(signedIn);
    renderHook(() => useLeaveIfSignedIn());
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(target));
  });

  it("without a usable next goes to a page that exists", async () => {
    setLocation("/login", `?next=${encodeURIComponent("https://elsewhere.example")}`);
    vi.mocked(api).mockResolvedValue(signedIn);
    renderHook(() => useLeaveIfSignedIn());
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("keeps the form for a signed-out visitor", async () => {
    vi.mocked(api).mockRejectedValue(signedOut());
    renderHook(() => useLeaveIfSignedIn());
    await waitFor(() => expect(api).toHaveBeenCalled());
    await act(async () => undefined);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("does not move a visitor who left before the answer came", async () => {
    const late = deferred<Me>();
    vi.mocked(api).mockReturnValue(late.promise as never);
    const { unmount } = renderHook(() => useLeaveIfSignedIn());
    unmount();
    await act(async () => late.resolve(signedIn));
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
