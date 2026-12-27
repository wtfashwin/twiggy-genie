// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, search: "" };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, useSearchParams: () => new URLSearchParams(nav.search) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import LoginPage from "@/app/login/page";
import { api } from "@/components/api";
import { FALLBACK_ERRORS } from "@/components/form-errors";

import { apiError, deferred, fakeApi } from "./support/fake-api";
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
});

const emailBox = () => screen.getByLabelText("Email") as HTMLInputElement;
const passwordBox = () => screen.getByLabelText("Password") as HTMLInputElement;
const submit = () => screen.getByRole("button", { name: /^log/i }) as HTMLButtonElement;

async function fill(user: ReturnType<typeof userEvent.setup>, e = email, p = password) {
  await user.clear(emailBox());
  await user.type(emailBox(), e);
  await user.type(passwordBox(), p);
}

describe("log in page", () => {
  it("starts with the email from the link, or empty", () => {
    serve(() => ({}));
    nav.search = `?email=${encodeURIComponent(email)}`;
    const filled = render(<LoginPage />);
    expect(emailBox().value).toBe(email);
    filled.unmount();
    nav.search = "";
    render(<LoginPage />);
    expect(emailBox().value).toBe("");
  });

  it("offers sign-up, and keeps the page the visitor came for", () => {
    serve(() => ({}));
    const plain = render(<LoginPage />);
    const link = screen.getByRole("link", { name: /Create an account/ });
    expect(routeExists(link.getAttribute("href")!)).toBe(true);
    expect(link.getAttribute("href")).not.toContain("next=");
    plain.unmount();
    const next = "/group/abc";
    nav.search = `?next=${encodeURIComponent(next)}`;
    render(<LoginPage />);
    const kept = screen.getByRole("link", { name: /Create an account/ });
    expect(kept.getAttribute("href")).toContain(`next=${encodeURIComponent(next)}`);
    expect(routeExists(kept.getAttribute("href")!)).toBe(true);
  });

  it("sends the typed email and password, clears the password and moves on", async () => {
    serve(() => ({}));
    const user = userEvent.setup();
    render(<LoginPage />);
    await fill(user);
    await user.click(submit());
    expect(loginCalls()).toHaveLength(1);
    expect(loginCalls()[0]![1]).toMatchObject({ method: "POST", body: { email, password } });
    expect(passwordBox().value).toBe("");
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("returns to the page named in the link after logging in", async () => {
    const next = "/group/abc";
    nav.search = `?next=${encodeURIComponent(next)}`;
    serve(() => ({}));
    const user = userEvent.setup();
    render(<LoginPage />);
    await fill(user);
    await user.click(submit());
    expect(nav.replace).toHaveBeenCalledWith(next);
  });

  it("while waiting, the button is busy and disabled, and the form is not sent twice", async () => {
    const wait = deferred();
    serve(() => wait.promise);
    const user = userEvent.setup();
    render(<LoginPage />);
    await fill(user);
    await user.click(submit());
    const button = submit();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await user.click(button);
    expect(loginCalls()).toHaveLength(1);
    await act(async () => wait.resolve());
  });

  it("shows the server's message in an alert that takes focus, and lets the visitor retry", async () => {
    const reason = "Wrong email or password";
    serve(() => {
      throw apiError(401, "INVALID_CREDENTIALS", reason);
    });
    const user = userEvent.setup();
    render(<LoginPage />);
    await fill(user);
    await user.click(submit());
    const alert = (await screen.findByRole("alert"));
    expect(alert.textContent).toBe(reason);
    expect(document.activeElement).toBe(alert);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(false);
    expect(passwordBox().value).toBe(password);
  });

  it("says something useful when the failure has no message of its own", async () => {
    serve(() => {
      throw "boom";
    });
    const user = userEvent.setup();
    render(<LoginPage />);
    await fill(user);
    await user.click(submit());
    const text = (await screen.findByRole("alert")).textContent!;
    expect(text).toBe(FALLBACK_ERRORS.login);
    expect(text).not.toContain("boom");
  });

  it("clears an old error when the next attempt starts", async () => {
    let fail = true;
    serve(() => {
      if (fail) throw apiError(401, "INVALID_CREDENTIALS", "Nope");
    });
    const user = userEvent.setup();
    render(<LoginPage />);
    await fill(user);
    await user.click(submit());
    expect(screen.queryByRole("alert")).not.toBeNull();
    fail = false;
    await user.click(submit());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
