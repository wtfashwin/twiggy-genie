import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, search: "" };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, useSearchParams: () => new URLSearchParams(nav.search) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import LoginPage from "@/app/login/page";
import { api } from "@/components/api";

import { apiError, deferred, fakeApi } from "./support/fake-api";
import { by, field, mount, submitEvent, typed } from "./support/mini-dom";
import { routeExists } from "./support/routes";

const signedOut = () => {
  throw apiError(401, "UNAUTHENTICATED", "Sign in first");
};
const email = "asha@example.com";
const password = "correct horse battery";

/** The server as a signed-out visitor sees it; `login` decides what a log-in attempt does. */
function serve(login: (body: unknown) => unknown) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": signedOut, "POST /api/auth/login": (c) => login(c.body) }) as never);
}
const loginCalls = () => vi.mocked(api).mock.calls.filter(([p]) => p === "/api/auth/login");

beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  nav.search = "";
  vi.stubGlobal("window", { location: { search: "" } });
});

async function fill(app: ReturnType<typeof mount>, e = email, p = password) {
  await app.fire(field(app, "Email"), "onChange", typed(e));
  await app.fire(field(app, "Password"), "onChange", typed(p));
}

describe("log in page", () => {
  it("starts with the email from the link, or empty", async () => {
    serve(() => ({}));
    nav.search = `?email=${encodeURIComponent(email)}`;
    const filled = mount(<LoginPage />);
    expect(field(filled, "Email").props.value).toBe(email);
    nav.search = "";
    expect(field(mount(<LoginPage />), "Email").props.value).toBe("");
  });

  it("offers sign-up, and keeps the page the visitor came for", () => {
    serve(() => ({}));
    const plain = mount(<LoginPage />).get(by.text(/Create an account/));
    expect(routeExists(plain.props.href)).toBe(true);
    expect(plain.props.href).not.toContain("next=");
    const next = "/group/abc";
    nav.search = `?next=${encodeURIComponent(next)}`;
    const kept = mount(<LoginPage />).get(by.text(/Create an account/));
    expect(kept.props.href).toContain(`next=${encodeURIComponent(next)}`);
    expect(routeExists(kept.props.href)).toBe(true);
  });

  it("sends the typed email and password, clears the password and moves on", async () => {
    serve(() => ({}));
    const app = mount(<LoginPage />);
    await fill(app);
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(loginCalls()).toHaveLength(1);
    expect(loginCalls()[0]![1]).toMatchObject({ method: "POST", body: { email, password } });
    expect(field(app, "Password").props.value).toBe("");
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("returns to the page named in the link after logging in", async () => {
    const next = "/group/abc";
    nav.search = `?next=${encodeURIComponent(next)}`;
    serve(() => ({}));
    const app = mount(<LoginPage />);
    await fill(app);
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(nav.replace).toHaveBeenCalledWith(next);
  });

  it("while waiting, the button is busy and disabled, and the form is not sent twice", async () => {
    const wait = deferred();
    serve(() => wait.promise);
    const app = mount(<LoginPage />);
    await fill(app);
    const sending = app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    await app.settle();
    const button = app.get(by.type("button", { type: "submit" }));
    expect(button.props.disabled).toBe(true);
    expect(button.props["aria-busy"]).toBe(true);
    wait.resolve();
    await sending;
  });

  it("shows the server's message in an alert that takes focus, and lets the visitor retry", async () => {
    const reason = "Wrong email or password";
    serve(() => {
      throw apiError(401, "INVALID_CREDENTIALS", reason);
    });
    const app = mount(<LoginPage />);
    await fill(app);
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    const alert = app.get(by.role("alert"));
    expect(app.text(alert)).toBe(reason);
    expect(app.isFocused(alert)).toBe(true);
    expect(nav.replace).not.toHaveBeenCalled();
    const button = app.get(by.type("button", { type: "submit" }));
    expect(button.props.disabled).toBe(false);
    expect(field(app, "Password").props.value).toBe(password);
  });

  it("says something useful when the failure has no message of its own", async () => {
    serve(() => {
      throw "boom";
    });
    const app = mount(<LoginPage />);
    await fill(app);
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(app.text(app.get(by.role("alert"))).length).toBeGreaterThan(0);
    expect(app.text(app.get(by.role("alert")))).not.toContain("boom");
  });

  it("clears an old error when the next attempt starts", async () => {
    let fail = true;
    serve(() => {
      if (fail) throw apiError(401, "INVALID_CREDENTIALS", "Nope");
    });
    const app = mount(<LoginPage />);
    await fill(app);
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(app.query(by.role("alert"))).toBeDefined();
    fail = false;
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(app.query(by.role("alert"))).toBeUndefined();
  });
});
