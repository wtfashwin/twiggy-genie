// @vitest-environment happy-dom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace } };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { afterPasswordEdit, PasswordChangeView, SecuritySection, type PasswordState } from "@/components/security-section";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { routeExists } from "./support/routes";

const oldPass = "old password 1";
const newPass = "new password 2";

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi(routes) as never);
}
let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  user = userEvent.setup();
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
});

const currentBox = () => screen.getByLabelText(/current/i) as HTMLInputElement;
const newBox = () => screen.getByLabelText(/new/i) as HTMLInputElement;
const changeSubmit = () => document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
const liveNotes = () => Array.from(document.querySelectorAll('p[aria-live="polite"]')).map((p) => p.textContent ?? "");
const firstAlert = () => screen.getAllByRole("alert")[0]!;
async function typePasswords() {
  await user.type(currentBox(), oldPass);
  await user.type(newBox(), newPass);
}
async function submitChange() {
  await typePasswords();
  await user.click(changeSubmit());
}

describe("what typing does to a password result", () => {
  it("a finished or failed result goes away; anything else stays", () => {
    const states: PasswordState[] = [{ kind: "idle" }, { kind: "busy" }, { kind: "done" }, { kind: "error", message: "x", field: "new" }];
    expect(states.map((s) => afterPasswordEdit(s).kind)).toEqual(["idle", "busy", "idle", "idle"]);
  });
});

describe("password change", () => {
  it("sends both passwords, then confirms and empties the fields", async () => {
    serve({ "POST /api/auth/password": () => ({}) });
    render(<SecuritySection />);
    await submitChange();
    await waitFor(() => expect(liveNotes().some((t) => t.length > 0)).toBe(true));
    expect(vi.mocked(api).mock.calls[0]![1]).toMatchObject({ method: "POST", body: { current_password: oldPass, new_password: newPass } });
    expect(currentBox().value).toBe("");
    expect(newBox().value).toBe("");
  });

  it("typing again removes the confirmation", async () => {
    serve({ "POST /api/auth/password": () => ({}) });
    render(<SecuritySection />);
    await submitChange();
    await waitFor(() => expect(liveNotes().some((t) => t.length > 0)).toBe(true));
    await user.type(newBox(), "x");
    expect(liveNotes().every((t) => t === "")).toBe(true);
  });

  it("a wrong current password is reported and focus goes to that field, keeping what was typed", async () => {
    serve({
      "POST /api/auth/password": () => {
        throw apiError(403, "WRONG_PASSWORD", "Current password is wrong");
      },
    });
    render(<SecuritySection />);
    await submitChange();
    await waitFor(() => expect(firstAlert().textContent).toBe("Current password is wrong"));
    expect(document.activeElement).toBe(currentBox());
    expect(newBox().value).toBe(newPass);
  });

  it("any other refusal sends focus to the new password field", async () => {
    serve({
      "POST /api/auth/password": () => {
        throw apiError(400, "INVALID_INPUT", "Too short");
      },
    });
    render(<SecuritySection />);
    await submitChange();
    await waitFor(() => expect(document.activeElement).toBe(newBox()));
  });

  it("a failure with no message of its own still says what happened", async () => {
    serve({
      "POST /api/auth/password": () => {
        throw "boom";
      },
    });
    render(<SecuritySection />);
    await submitChange();
    await waitFor(() => expect((firstAlert().textContent ?? "").length).toBeGreaterThan(0));
    expect(firstAlert().textContent).not.toContain("boom");
  });

  it("the button is busy while the change is sent", async () => {
    const wait = deferred();
    serve({ "POST /api/auth/password": () => wait.promise });
    render(<SecuritySection />);
    await submitChange();
    await waitFor(() => expect(changeSubmit().disabled).toBe(true));
    expect(changeSubmit().getAttribute("aria-busy")).toBe("true");
    await act(async () => wait.resolve());
  });

  it("works without an edit callback and a submit that returns nothing", async () => {
    const onSubmit = vi.fn();
    render(<PasswordChangeView state={{ kind: "idle" }} onSubmit={onSubmit} />);
    await typePasswords();
    await user.click(changeSubmit());
    expect(onSubmit).toHaveBeenCalledWith(oldPass, newPass);
    expect(currentBox().value).toBe(oldPass);
  });
});

describe("log out everywhere", () => {
  const ask = () => screen.getByRole("button", { name: /log out of all/i });
  const confirmGroup = () => screen.getByRole("group");

  it("asks first, moving focus to the question, and cancel puts focus back on the opener", async () => {
    render(<SecuritySection />);
    await user.click(ask());
    const group = confirmGroup();
    expect(document.activeElement).toBe(group);
    expect(routeExists(within(group).getByRole("link").getAttribute("href")!)).toBe(true);
    const buttons = within(group).getAllByRole("button");
    await user.click(buttons[1]!);
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(ask());
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("confirming logs out on the server and goes to the login page", async () => {
    serve({ "POST /api/auth/logout-all": () => ({}) });
    render(<SecuritySection />);
    await user.click(ask());
    await user.click(within(confirmGroup()).getAllByRole("button")[0]!);
    await waitFor(() => expect(nav.replace).toHaveBeenCalled());
    expect(vi.mocked(api).mock.calls[0]![1]).toMatchObject({ method: "POST" });
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("while it runs both buttons are locked", async () => {
    const wait = deferred();
    serve({ "POST /api/auth/logout-all": () => wait.promise });
    render(<SecuritySection />);
    await user.click(ask());
    await user.click(within(confirmGroup()).getAllByRole("button")[0]!);
    await waitFor(() => expect(within(confirmGroup()).getAllByRole("button")[0]!.hasAttribute("disabled")).toBe(true));
    for (const b of within(confirmGroup()).getAllByRole("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
    await act(async () => wait.resolve());
  });

  it("a failure shows the reason and frees the buttons; a bare failure shows a general message", async () => {
    let fail: unknown = new Error("Server down");
    serve({
      "POST /api/auth/logout-all": () => {
        throw fail;
      },
    });
    render(<SecuritySection />);
    await user.click(ask());
    const confirm = () => within(confirmGroup()).getAllByRole("button")[0] as HTMLButtonElement;
    await user.click(confirm());
    await waitFor(() => expect(document.body.textContent).toContain("Server down"));
    expect(confirm().disabled).toBe(false);
    expect(nav.replace).not.toHaveBeenCalled();
    fail = "boom";
    await user.click(confirm());
    await waitFor(() => expect(document.body.textContent).not.toContain("Server down"));
    expect(document.body.textContent).not.toContain("boom");
  });
});
