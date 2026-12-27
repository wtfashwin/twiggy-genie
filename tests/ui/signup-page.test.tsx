import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace } };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import SignupPage from "@/app/signup/page";
import { api } from "@/components/api";
import { EMAIL_HELP, loginHref } from "@/components/form-errors";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/core/constants";
import { suggestEmailFix } from "@/core/email";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { by, field, mount, submitEvent, typed, type App } from "./support/mini-dom";
import { routeExists } from "./support/routes";

const typo = "asha@gmial.com";
const fixed = suggestEmailFix(typo)!;
const good = "asha@example.com";
const password = "long enough password";

function serve(signup: Handler) {
  vi.mocked(api).mockImplementation(
    fakeApi({
      "GET /api/me": () => {
        throw apiError(401, "UNAUTHENTICATED", "Sign in");
      },
      "POST /api/auth/signup": signup,
    }) as never,
  );
}
const signupCalls = () => vi.mocked(api).mock.calls.filter(([p]) => p === "/api/auth/signup");
const form = (app: App) => app.get(by.role("form"));
const typeInto = (app: App, label: string | RegExp, value: string) => app.fire(field(app, label), "onChange", typed(value));

beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("window", { location: { search: "" } });
});

describe("sign up page", () => {
  it("states the password rule from the shared limits", () => {
    serve(() => ({}));
    const app = mount(<SignupPage />);
    const input = field(app, "Password");
    expect(input.props.minLength).toBe(PASSWORD_MIN_LENGTH);
    expect(input.props.maxLength).toBe(PASSWORD_MAX_LENGTH);
    expect(app.text()).toContain(String(PASSWORD_MIN_LENGTH));
  });

  it("links to log in", () => {
    serve(() => ({}));
    const link = mount(<SignupPage />).all(by.type("a")).find((l) => String(l.props.href).startsWith("/login"))!;
    expect(routeExists(link.props.href)).toBe(true);
  });

  it("creates the account without a name when none is typed, then opens the profile page", async () => {
    serve(() => ({}));
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    await typeInto(app, "Password", password);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(signupCalls()[0]![1]).toMatchObject({ method: "POST", body: { name: undefined, email: good, password } });
    expect(field(app, "Password").props.value).toBe("");
    expect(app.text(app.get(by.type("p", { role: "status" })))).not.toBe("");
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("sends the typed name", async () => {
    serve(() => ({}));
    const app = mount(<SignupPage />);
    const name = "Asha Rao";
    await typeInto(app, /name/i, name);
    await typeInto(app, "Email", good);
    await typeInto(app, "Password", password);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(signupCalls()[0]![1]).toMatchObject({ body: { name } });
  });

  it("goes to the page named in ?next= when it is a path on this site", async () => {
    const next = "/group/abc";
    vi.stubGlobal("location", { search: `?next=${encodeURIComponent(next)}` });
    serve(() => ({}));
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(nav.replace).toHaveBeenCalledWith(next);
  });

  it("still signs up where the page has no location to read", async () => {
    vi.stubGlobal("location", undefined);
    serve(() => ({}));
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("offers the likely email fix first, focuses it, and sends nothing yet", async () => {
    serve(() => ({}));
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", typo);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(signupCalls()).toHaveLength(0);
    const useFix = app.get(by.role("button", new RegExp(fixed.replace(/\./g, "\\."))));
    expect(app.text()).toContain(fixed);
    expect(app.isFocused(useFix)).toBe(true);
  });

  it("tapping the fix puts it in the field and focuses the field", async () => {
    serve(() => ({}));
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", typo);
    await app.fire(form(app), "onSubmit", submitEvent());
    await app.fire(app.get(by.role("button", new RegExp(fixed.replace(/\./g, "\\.")))), "onClick");
    expect(field(app, "Email").props.value).toBe(fixed);
    expect(app.isFocused(field(app, "Email"))).toBe(true);
    expect(app.text()).not.toContain(`${fixed}?`);
  });

  it("editing the email withdraws the offer; submitting again with the offer showing goes through", async () => {
    serve(() => ({}));
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", typo);
    await app.fire(form(app), "onSubmit", submitEvent());
    await typeInto(app, "Email", typo + "m");
    expect(app.text()).not.toContain(fixed);
    await typeInto(app, "Email", typo);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(signupCalls()).toHaveLength(0);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(signupCalls()).toHaveLength(1);
  });

  it("while waiting the button is busy and says so", async () => {
    const wait = deferred();
    serve(() => wait.promise);
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    const sending = app.fire(form(app), "onSubmit", submitEvent());
    await app.settle();
    const button = app.get(by.type("button", { type: "submit" }));
    expect(button.props.disabled).toBe(true);
    expect(button.props["aria-busy"]).toBe(true);
    wait.resolve();
    await sending;
    expect(app.get(by.type("button", { type: "submit" })).props.disabled).toBe(true);
  });

  it("an email already in use shows the message and a link to log in with that email", async () => {
    serve(() => {
      throw apiError(400, "INVALID_INPUT", "An account with this email already exists. Log in instead.");
    });
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    await app.fire(form(app), "onSubmit", submitEvent());
    const alert = app.get(by.role("alert"));
    expect(app.isFocused(alert)).toBe(true);
    const link = app.all(by.type("a")).find((l) => l.props.href === loginHref(good));
    expect(link).toBeDefined();
    expect(app.get(by.type("button", { type: "submit" })).props.disabled).toBe(false);
  });

  it("a rejected email is explained in plain words with no login link", async () => {
    serve(() => {
      throw apiError(400, "INVALID_INPUT", "email: Invalid email");
    });
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    await app.fire(form(app), "onSubmit", submitEvent());
    expect(app.text(app.get(by.role("alert")))).toContain(EMAIL_HELP);
    expect(app.all(by.type("a")).some((l) => l.props.href === loginHref(good))).toBe(false);
  });

  it("an unexpected failure falls back to a retry message", async () => {
    serve(() => {
      throw "boom";
    });
    const app = mount(<SignupPage />);
    await typeInto(app, "Email", good);
    await app.fire(form(app), "onSubmit", submitEvent());
    const text = app.text(app.get(by.role("alert")));
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("boom");
  });
});
