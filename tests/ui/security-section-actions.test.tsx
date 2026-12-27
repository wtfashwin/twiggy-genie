import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace } };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { afterPasswordEdit, PasswordChangeView, SecuritySection, type PasswordState } from "@/components/security-section";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { by, field, mount, submitEvent, typed, type App } from "./support/mini-dom";
import { routeExists } from "./support/routes";

const oldPass = "old password 1";
const newPass = "new password 2";

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi(routes) as never);
}
beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
});

const changeForm = (app: App) => app.all(by.role("form"))[0]!;
async function typePasswords(app: App) {
  await app.fire(field(app, /current/i), "onChange", typed(oldPass));
  await app.fire(field(app, /new/i), "onChange", typed(newPass));
}
async function submitChange(app: App) {
  await typePasswords(app);
  await app.fire(changeForm(app), "onSubmit", submitEvent());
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
    const app = mount(<SecuritySection />);
    await submitChange(app);
    expect(vi.mocked(api).mock.calls[0]![1]).toMatchObject({ method: "POST", body: { current_password: oldPass, new_password: newPass } });
    expect(field(app, /current/i).props.value).toBe("");
    expect(field(app, /new/i).props.value).toBe("");
    const live = app.all((n) => n.type === "p" && n.props["aria-live"] === "polite").map((p) => app.text(p));
    expect(live.some((t) => t.length > 0)).toBe(true);
  });

  it("typing again removes the confirmation", async () => {
    serve({ "POST /api/auth/password": () => ({}) });
    const app = mount(<SecuritySection />);
    await submitChange(app);
    await app.fire(field(app, /new/i), "onChange", typed("x"));
    const live = app.all((n) => n.type === "p" && n.props["aria-live"] === "polite").map((p) => app.text(p));
    expect(live.every((t) => t === "")).toBe(true);
  });

  it("a wrong current password is reported and focus goes to that field, keeping what was typed", async () => {
    serve({
      "POST /api/auth/password": () => {
        throw apiError(403, "WRONG_PASSWORD", "Current password is wrong");
      },
    });
    const app = mount(<SecuritySection />);
    await submitChange(app);
    expect(app.text(app.all(by.role("alert"))[0]!)).toBe("Current password is wrong");
    expect(app.isFocused(field(app, /current/i))).toBe(true);
    expect(field(app, /new/i).props.value).toBe(newPass);
  });

  it("any other refusal sends focus to the new password field", async () => {
    serve({
      "POST /api/auth/password": () => {
        throw apiError(400, "INVALID_INPUT", "Too short");
      },
    });
    const app = mount(<SecuritySection />);
    await submitChange(app);
    expect(app.isFocused(field(app, /new/i))).toBe(true);
  });

  it("a failure with no message of its own still says what happened", async () => {
    serve({
      "POST /api/auth/password": () => {
        throw "boom";
      },
    });
    const app = mount(<SecuritySection />);
    await submitChange(app);
    const text = app.text(app.all(by.role("alert"))[0]!);
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("boom");
  });

  it("the button is busy while the change is sent", async () => {
    const wait = deferred();
    serve({ "POST /api/auth/password": () => wait.promise });
    const app = mount(<SecuritySection />);
    await typePasswords(app);
    const sending = app.fire(changeForm(app), "onSubmit", submitEvent());
    await app.settle();
    const submit = app.all(by.type("button", { type: "submit" }))[0]!;
    expect(submit.props.disabled).toBe(true);
    expect(submit.props["aria-busy"]).toBe(true);
    wait.resolve();
    await sending;
  });

  it("works without an edit callback and a submit that returns nothing", async () => {
    const onSubmit = vi.fn();
    const app = mount(<PasswordChangeView state={{ kind: "idle" }} onSubmit={onSubmit} />);
    await app.fire(field(app, /current/i), "onChange", typed(oldPass));
    await app.fire(field(app, /new/i), "onChange", typed(newPass));
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(onSubmit).toHaveBeenCalledWith(oldPass, newPass);
    expect(field(app, /current/i).props.value).toBe(oldPass);
  });
});

describe("log out everywhere", () => {
  const ask = (app: App) => app.get(by.role("button", /log out of all/i));

  it("asks first, moving focus to the question, and cancel puts focus back on the opener", async () => {
    const app = mount(<SecuritySection />);
    await app.fire(ask(app), "onClick");
    const group = app.get(by.role("group"));
    expect(app.isFocused(group)).toBe(true);
    const link = app.within(group, by.type("a"))[0]!;
    expect(routeExists(link.props.href)).toBe(true);
    const buttons = app.within(group, by.type("button"));
    await app.fire(buttons[1]!, "onClick");
    expect(app.query(by.role("group"))).toBeUndefined();
    expect(app.isFocused(ask(app))).toBe(true);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("confirming logs out on the server and goes to the login page", async () => {
    serve({ "POST /api/auth/logout-all": () => ({}) });
    const app = mount(<SecuritySection />);
    await app.fire(ask(app), "onClick");
    await app.fire(app.within(app.get(by.role("group")), by.type("button"))[0]!, "onClick");
    expect(vi.mocked(api).mock.calls[0]![1]).toMatchObject({ method: "POST" });
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
  });

  it("while it runs both buttons are locked", async () => {
    const wait = deferred();
    serve({ "POST /api/auth/logout-all": () => wait.promise });
    const app = mount(<SecuritySection />);
    await app.fire(ask(app), "onClick");
    const pending = app.fire(app.within(app.get(by.role("group")), by.type("button"))[0]!, "onClick");
    await app.settle();
    for (const b of app.within(app.get(by.role("group")), by.type("button"))) expect(b.props.disabled).toBe(true);
    wait.resolve();
    await pending;
  });

  it("a failure shows the reason and frees the buttons; a bare failure shows a general message", async () => {
    let fail: unknown = new Error("Server down");
    serve({
      "POST /api/auth/logout-all": () => {
        throw fail;
      },
    });
    const app = mount(<SecuritySection />);
    await app.fire(ask(app), "onClick");
    const confirm = () => app.within(app.get(by.role("group")), by.type("button"))[0]!;
    await app.fire(confirm(), "onClick");
    expect(app.text()).toContain("Server down");
    expect(confirm().props.disabled).toBe(false);
    expect(nav.replace).not.toHaveBeenCalled();
    fail = "boom";
    await app.fire(confirm(), "onClick");
    expect(app.text()).not.toContain("Server down");
    expect(app.text()).not.toContain("boom");
  });
});
