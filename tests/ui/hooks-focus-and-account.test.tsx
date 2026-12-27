import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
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
import { by, mount, type App } from "./support/mini-dom";
import { routeExists } from "./support/routes";

const setLocation = (pathname: string, search = "", hash = "") => vi.stubGlobal("window", { location: { pathname, search, hash } });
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

  it("useFocusWhen takes focus each time the condition turns true", async () => {
    const Probe = ({ when }: { when: unknown }) => <button ref={useFocusWhen<HTMLButtonElement>(when)} />;
    const app = mount(<Probe when={false} />);
    expect(app.focused).toBeUndefined();
    await app.rerender(<Probe when="problem" />);
    expect(app.isFocused(app.get(by.type("button")))).toBe(true);
  });

  it("useRefocusOnClose returns focus to the opener only after the group closes", async () => {
    const Probe = ({ open }: { open: boolean }) => <button ref={useRefocusOnClose<HTMLButtonElement>(open)} />;
    const app = mount(<Probe open={false} />);
    await app.rerender(<Probe open />);
    expect(app.focused).toBeUndefined();
    await app.rerender(<Probe open={false} />);
    expect(app.isFocused(app.get(by.type("button")))).toBe(true);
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

type MeResult = ReturnType<typeof useMe>;
function MeProbe({ options, report }: { options?: { optional?: boolean }; report: (r: MeResult) => void }) {
  report(useMe(options));
  return null;
}
function useMeProbe(options?: { optional?: boolean }) {
  const report = vi.fn<(r: MeResult) => void>();
  const result = {
    get current() {
      return report.mock.lastCall![0];
    },
  };
  return { app: mount(<MeProbe options={options} report={report} />), result };
}
const signedIn: Me = makeMe();

describe("signed-in user hook", () => {
  it("is undefined while loading, then the account", async () => {
    const wait = deferred<Me>();
    vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": () => wait.promise }) as never);
    const { app, result } = useMeProbe();
    expect(result.current.me).toBeUndefined();
    wait.resolve(signedIn);
    await app.settle();
    expect(result.current.me).toEqual(signedIn);
    expect(result.current.failed).toBe(false);
  });

  it("signed out: sends the visitor to login carrying where they were", async () => {
    setLocation("/orders", "?a=1", "#b");
    vi.mocked(api).mockRejectedValue(apiError(401, "UNAUTHENTICATED", "Sign in"));
    const { app, result } = useMeProbe();
    await app.settle();
    expect(result.current.me).toBeNull();
    expect(nav.replace).toHaveBeenCalledWith(loginPathFor("/orders?a=1#b"));
  });

  it("signed out on a page that allows it: stays put", async () => {
    vi.mocked(api).mockRejectedValue(apiError(401, "UNAUTHENTICATED", "Sign in"));
    const { app, result } = useMeProbe({ optional: true });
    await app.settle();
    expect(result.current.me).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("another failure is reported as failed, and reload tries again", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(signedIn);
    const { app, result } = useMeProbe();
    await app.settle();
    expect(result.current.failed).toBe(true);
    expect(nav.replace).not.toHaveBeenCalled();
    result.current.reload();
    await app.settle();
    expect(result.current.failed).toBe(false);
    expect(result.current.me).toEqual(signedIn);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("an answer that arrives after the page is gone changes nothing", async () => {
    const late = deferred<Me>();
    vi.mocked(api).mockReturnValue(late.promise as never);
    const { app } = useMeProbe();
    app.unmount();
    const before = app.renders;
    late.resolve(signedIn);
    await app.settle();
    expect(app.renders).toBe(before);
  });

  it("a failure that arrives after the page is gone does not redirect", async () => {
    const late = deferred<Me>();
    vi.mocked(api).mockReturnValue(late.promise as never);
    const { app } = useMeProbe();
    app.unmount();
    late.reject(apiError(401, "UNAUTHENTICATED", "Sign in"));
    await app.settle();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("leave when already signed in", () => {
  const Probe = () => (useLeaveIfSignedIn(), null);
  let app: App;

  it("goes to the page named in ?next=", async () => {
    const target = "/group/xyz";
    setLocation("/login", `?next=${encodeURIComponent(target)}`);
    vi.mocked(api).mockResolvedValue(signedIn);
    app = mount(<Probe />);
    await app.settle();
    expect(nav.replace).toHaveBeenCalledWith(target);
  });

  it("without a usable next goes to a page that exists", async () => {
    setLocation("/login", `?next=${encodeURIComponent("https://elsewhere.example")}`);
    vi.mocked(api).mockResolvedValue(signedIn);
    app = mount(<Probe />);
    await app.settle();
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("keeps the form for a signed-out visitor", async () => {
    vi.mocked(api).mockRejectedValue(apiError(401, "UNAUTHENTICATED", "Sign in"));
    app = mount(<Probe />);
    await app.settle();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("does not move a visitor who left before the answer came", async () => {
    const late = deferred<Me>();
    vi.mocked(api).mockReturnValue(late.promise as never);
    app = mount(<Probe />);
    app.unmount();
    late.resolve(signedIn);
    await app.settle();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
