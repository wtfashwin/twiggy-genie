// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => {
  const router = { replace: () => undefined };
  return { useRouter: () => router };
});
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import SignupPage from "@/app/signup/page";
import { api } from "@/components/api";

import { apiError, fakeApi } from "./support/fake-api";

const email = "asha@example.com";
const password = "long enough password";

/** The server for a signed-out visitor; `signup` decides what creating the account does. */
function serve(signup: () => unknown) {
  vi.mocked(api).mockImplementation(
    fakeApi({
      "GET /api/me": () => {
        throw apiError(401, "UNAUTHENTICATED", "Sign in");
      },
      "POST /api/auth/signup": signup,
    }) as never,
  );
}
const submitButton = () => screen.getByRole("button", { name: /^(Create account|Creating)/ }) as HTMLButtonElement;
async function signUp() {
  const user = userEvent.setup();
  render(<SignupPage />);
  await user.type(screen.getByLabelText("Email"), email);
  await user.type(screen.getByLabelText(/^Password/), password);
  await user.click(submitButton());
}

beforeEach(() => {
  vi.mocked(api).mockReset();
});

describe("sign-up while the profile page is opening", () => {
  it("says nothing before sign-up", () => {
    serve(() => ({}));
    render(<SignupPage />);
    expect(document.body.textContent).not.toContain("Account created");
  });

  it("after the account is made, keeps the button disabled and says what is happening", async () => {
    serve(() => ({}));
    await signUp();
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Account created. Opening your profile");
    expect(submitButton().disabled).toBe(true);
  });

  it("leaves the checks to the page's own messages, not the browser's bubble", () => {
    serve(() => ({}));
    render(<SignupPage />);
    expect(document.querySelector("form")!.noValidate).toBe(true);
  });

  it("a failed sign-up shows no opening line and enables the button again", async () => {
    serve(() => {
      throw new Error("x");
    });
    await signUp();
    expect(document.body.textContent).not.toContain("Account created");
    expect(submitButton().disabled).toBe(false);
  });
});
