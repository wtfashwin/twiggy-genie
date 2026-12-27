// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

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
const box = (label: string | RegExp) => screen.getByLabelText(label) as HTMLInputElement;
const submitButton = () => screen.getByRole("button", { name: /^(Create account|Creating)/ }) as HTMLButtonElement;
const fixButton = () => screen.getByRole("button", { name: new RegExp(fixed.replace(/\./g, "\\.")) });
const typeInto = async (u: ReturnType<typeof userEvent.setup>, label: string | RegExp, value: string) => {
  await u.clear(box(label));
  await u.type(box(label), value);
};
const goTo = (search: string) => window.history.pushState({}, "", `/signup${search}`);

beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  goTo("");
});
afterEach(() => vi.unstubAllGlobals());

describe("sign up page", () => {
  it("states the password rule from the shared limits", () => {
    serve(() => ({}));
    render(<SignupPage />);
    const input = box(/^Password/);
    expect(input.minLength).toBe(PASSWORD_MIN_LENGTH);
    expect(input.maxLength).toBe(PASSWORD_MAX_LENGTH);
    expect(document.body.textContent).toContain(String(PASSWORD_MIN_LENGTH));
  });

  it("links to log in", () => {
    serve(() => ({}));
    render(<SignupPage />);
    const link = screen.getAllByRole("link").find((l) => l.getAttribute("href")!.startsWith("/login"))!;
    expect(routeExists(link.getAttribute("href")!)).toBe(true);
  });

  it("creates the account without a name when none is typed, then opens the profile page", async () => {
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await typeInto(u, /^Password/, password);
    await u.click(submitButton());
    expect(signupCalls()[0]![1]).toMatchObject({ method: "POST", body: { name: undefined, email: good, password } });
    expect(box(/^Password/).value).toBe("");
    expect(screen.getByRole("status").textContent).not.toBe("");
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("sends the typed name", async () => {
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    const name = "Asha Rao";
    await typeInto(u, /name/i, name);
    await typeInto(u, "Email", good);
    await typeInto(u, /^Password/, password);
    await u.click(submitButton());
    expect(signupCalls()[0]![1]).toMatchObject({ body: { name } });
  });

  it("goes to the page named in ?next= when it is a path on this site", async () => {
    const next = "/group/abc";
    goTo(`?next=${encodeURIComponent(next)}`);
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await u.click(submitButton());
    expect(nav.replace).toHaveBeenCalledWith(next);
  });

  it("still signs up where the page has no location to read", async () => {
    vi.stubGlobal("location", undefined);
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await u.click(submitButton());
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("offers the likely email fix first, focuses it, and sends nothing yet", async () => {
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", typo);
    await u.click(submitButton());
    expect(signupCalls()).toHaveLength(0);
    const useFix = fixButton();
    expect(document.body.textContent).toContain(fixed);
    expect(document.activeElement).toBe(useFix);
  });

  it("tapping the fix puts it in the field and focuses the field", async () => {
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", typo);
    await u.click(submitButton());
    await u.click(fixButton());
    expect(box("Email").value).toBe(fixed);
    expect(document.activeElement).toBe(box("Email"));
    expect(document.body.textContent).not.toContain(`${fixed}?`);
  });

  it("editing the email withdraws the offer; submitting again with the offer showing goes through", async () => {
    serve(() => ({}));
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", typo);
    await u.click(submitButton());
    await u.type(box("Email"), "m");
    expect(document.body.textContent).not.toContain(fixed);
    await typeInto(u, "Email", typo);
    await u.click(submitButton());
    expect(signupCalls()).toHaveLength(0);
    await u.click(submitButton());
    expect(signupCalls()).toHaveLength(1);
  });

  it("while waiting the button is busy and says so", async () => {
    const wait = deferred();
    serve(() => wait.promise);
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await u.click(submitButton());
    const button = submitButton();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await act(async () => wait.resolve());
    expect(submitButton().disabled).toBe(true);
  });

  it("an email already in use shows the message and a link to log in with that email", async () => {
    serve(() => {
      throw apiError(400, "INVALID_INPUT", "An account with this email already exists. Log in instead.");
    });
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await u.click(submitButton());
    const alert = (await screen.findByRole("alert"));
    expect(document.activeElement).toBe(alert);
    const link = screen.getAllByRole("link").find((l) => l.getAttribute("href") === loginHref(good));
    expect(link!.textContent).toMatch(/log in/i);
    expect(submitButton().disabled).toBe(false);
  });

  it("a rejected email is explained in plain words with no login link", async () => {
    serve(() => {
      throw apiError(400, "INVALID_INPUT", "email: Invalid email");
    });
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await u.click(submitButton());
    expect((await screen.findByRole("alert")).textContent).toContain(EMAIL_HELP);
    expect(screen.getAllByRole("link").some((l) => l.getAttribute("href") === loginHref(good))).toBe(false);
  });

  it("an unexpected failure falls back to a retry message", async () => {
    serve(() => {
      throw "boom";
    });
    const u = userEvent.setup();
    render(<SignupPage />);
    await typeInto(u, "Email", good);
    await u.click(submitButton());
    const text = (await screen.findByRole("alert")).textContent!;
    expect(text).toBe("Sign-up did not work. Check your connection and try again."); // the page's own fallback, not exported
    expect(text).not.toContain("boom");
  });
});
