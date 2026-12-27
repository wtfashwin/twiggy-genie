import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, search: "" };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => "/profile", useSearchParams: () => new URLSearchParams(nav.search) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));
// The picker has its own tests; here it is a handle for the page to be told a place was chosen.
vi.mock("@/components/location-picker", () => ({
  LocationPicker: (p: { onChange: unknown; onBlocked: unknown; idleLine?: string; value: unknown }) => ({ type: "div", props: { "data-picker": "", onChange: p.onChange, onBlocked: p.onBlocked, "data-idle": p.idleLine ?? "", "data-value": JSON.stringify(p.value) } }),
}));

import ProfilePage from "@/app/profile/page";
import { api } from "@/components/api";
import { formProblem } from "@/components/form-errors";
import { toProfileBody } from "@/components/profile-fields";
import { pickLabel, savedReachLine } from "@/components/location-state";
import { CITIES, DIETS } from "@/core/constants";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { me as makeMe, profile } from "./support/fixtures";
import { by, mount, submitEvent, typed, type App } from "./support/mini-dom";

const centre = profile({ food_set: false, diet: "nonveg", allergens: [], untracked_allergens: [], budget_inr: undefined, deliver_to: { label: "City centre", city: CITIES[0], is_default: true } });

function serve(account: ReturnType<typeof makeMe>, save: Handler = () => profile()) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": () => account, "PUT /api/profile": save }) as never);
}
const open = async (account = makeMe(), save?: Handler) => {
  serve(account, save);
  const app = mount(<ProfilePage />);
  await app.settle();
  return app;
};
const profileForm = (app: App) => app.all(by.role("form")).find((f) => f.props.id !== undefined)!;
const picker = (app: App) => app.get((n) => "data-picker" in n.props);
const changeButton = (app: App) => app.get((n) => n.type === "button" && "aria-expanded" in n.props);
const saveButton = (app: App) => app.within(profileForm(app), by.type("button", { type: "submit" }))[0];
const saves = () => vi.mocked(api).mock.calls.filter(([p, c]) => p === "/api/profile" && c?.method === "PUT");
const dietButton = (app: App, i: number) => app.all((n) => n.type === "button" && "aria-pressed" in n.props)[i]!;
const saved = (app: App) => app.all((n) => n.type === "p" && n.props["aria-live"] === "polite" && n.props.tabIndex === -1).map((p) => app.text(p)).join("");

beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  nav.search = "";
  vi.stubGlobal("window", { location: { pathname: "/profile", search: "", hash: "" } });
  vi.stubGlobal("document", { getElementById: () => null });
});

describe("profile page: before the profile is shown", () => {
  it("shows a loading placeholder with a name, and no editor", () => {
    vi.mocked(api).mockImplementation(() => new Promise(() => undefined));
    const app = mount(<ProfilePage />);
    expect(String(app.get(by.role("status")).props["aria-label"]).length).toBeGreaterThan(0);
    expect(app.all(by.role("form"))).toHaveLength(0);
  });

  it("offers a retry when the account cannot be loaded", async () => {
    let calls = 0;
    vi.mocked(api).mockImplementation((async () => {
      if (calls++ === 0) throw new Error("offline");
      return makeMe();
    }) as never);
    const app = mount(<ProfilePage />);
    await app.settle();
    await app.fire(app.get(by.type("button", { type: "button" })), "onClick");
    expect(calls).toBe(2);
    expect(app.all(by.role("form")).length).toBeGreaterThan(0);
  });

  it("shows the account email and the security section once loaded", async () => {
    const account = makeMe();
    const app = await open(account);
    expect(app.text()).toContain(account.account.email!);
    expect(app.all(by.role("form"))).toHaveLength(2);
  });
});

describe("profile page: the place card", () => {
  it("shows a saved place with its address and what delivers there", async () => {
    const account = makeMe();
    const app = await open(account);
    const d = account.profile.deliver_to;
    expect(app.text()).toContain(d.label);
    expect(app.text()).toContain(d.address_line!);
    expect(app.text()).toContain(savedReachLine(d, d.pod)!);
    expect(app.query((n) => "data-picker" in n.props)).toBeUndefined();
  });

  it("for the sample address, says so and does not claim a reach", async () => {
    const app = await open(makeMe({}, centre));
    expect(app.text()).toContain(savedReachLine(centre.deliver_to, undefined)!);
    expect(app.text()).toContain(centre.deliver_to.label);
  });

  it("says nothing can be worked out when a saved place has no reach", async () => {
    const account = makeMe({}, profile({ deliver_to: { ...profile().deliver_to, pod: undefined } }));
    const withReach = await open(makeMe());
    const without = await open(account);
    expect(without.text()).not.toBe(withReach.text());
    expect(without.text()).not.toContain(savedReachLine(profile().deliver_to, profile().deliver_to.pod)!);
  });

  it("opening the picker hands it the saved reach line while the city is unchanged, and closing hides it", async () => {
    const account = makeMe();
    const app = await open(account);
    await app.fire(changeButton(app), "onClick");
    expect(changeButton(app).props["aria-expanded"]).toBe(true);
    const d = account.profile.deliver_to;
    expect(picker(app).props["data-idle"]).toBe(savedReachLine(d, d.pod));
    await app.fire(picker(app), "onChange", { city: CITIES[2] });
    expect(picker(app).props["data-idle"]).toBe("");
    await app.fire(changeButton(app), "onClick");
    expect(app.query((n) => "data-picker" in n.props)).toBeUndefined();
  });

  it("a chosen place is announced as pending until saved", async () => {
    const account = makeMe();
    const app = await open(account);
    const pick = { source: "gps", lat: 1, lng: 2 } as const;
    await app.fire(changeButton(app), "onClick");
    await app.fire(picker(app), "onChange", { pick });
    await app.fire(changeButton(app), "onClick");
    expect(app.text()).toContain(pickLabel(pick, account.profile.city));
  });

  it("a place outside the area holds Save, and closing the picker drops it and says so", async () => {
    const app = await open();
    const pick = { source: "gps", lat: 1, lng: 2 } as const;
    await app.fire(changeButton(app), "onClick");
    await app.fire(picker(app), "onChange", { pick });
    await app.fire(picker(app), "onBlocked", true);
    expect(saveButton(app)!.props.disabled).toBe(true);
    const before = app.text();
    await app.fire(changeButton(app), "onClick");
    expect(app.text()).not.toContain(pickLabel(pick, makeMe().profile.city));
    expect(app.text()).not.toBe(before);
    expect(saveButton(app)).toBeUndefined();
  });

  it("choosing another place after a hold releases Save", async () => {
    const app = await open();
    await app.fire(changeButton(app), "onClick");
    await app.fire(picker(app), "onBlocked", true);
    await app.fire(picker(app), "onChange", { addressLine: "x" });
    expect(saveButton(app)!.props.disabled).toBe(true);
    await app.fire(picker(app), "onChange", { pick: { source: "centre" } });
    expect(saveButton(app)!.props.disabled).toBe(false);
  });
});

describe("profile page: saving", () => {
  it("the Save bar appears only when something changed, and goes when it is changed back", async () => {
    const account = makeMe();
    const app = await open(account);
    expect(saveButton(app)).toBeUndefined();
    const other = DIETS.findIndex((d) => d !== account.profile.diet);
    const current = DIETS.indexOf(account.profile.diet);
    await app.fire(dietButton(app, other), "onClick");
    expect(saveButton(app)).toBeDefined();
    await app.fire(dietButton(app, current), "onClick");
    expect(saveButton(app)).toBeUndefined();
  });

  it("sends the edited form, shows the saved line with focus, reloads the account and hides the bar", async () => {
    const account = makeMe();
    const next = profile({ diet: DIETS[0] === account.profile.diet ? DIETS[1] : DIETS[0] });
    const app = await open(account, () => next);
    const other = DIETS.indexOf(next.diet);
    await app.fire(dietButton(app, other), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    const body = saves()[0]![1]!.body;
    expect(body).toMatchObject({ diet: next.diet, city: account.profile.city });
    expect(body).toEqual(toProfileBody({ diet: next.diet, allergens: [...account.profile.allergens], custom: [...account.profile.untracked_allergens], city: account.profile.city, budget: String(account.profile.budget_inr), addressLine: account.profile.deliver_to.address_line ?? "" }, account.profile.deliver_to.address_line ?? ""));
    expect(saved(app).length).toBeGreaterThan(0);
    expect(app.isFocused(app.get((n) => n.type === "p" && n.props.tabIndex === -1))).toBe(true);
    expect(saveButton(app)).toBeUndefined();
    expect(vi.mocked(api).mock.calls.filter(([p]) => p === "/api/me").length).toBeGreaterThan(1);
  });

  it("while saving the fields are locked and the button says so", async () => {
    const wait = deferred<ReturnType<typeof profile>>();
    const account = makeMe();
    const app = await open(account, () => wait.promise);
    await app.fire(dietButton(app, DIETS.findIndex((d) => d !== account.profile.diet)), "onClick");
    const pending = app.fire(profileForm(app), "onSubmit", submitEvent());
    await app.settle();
    expect(app.get(by.type("fieldset", { disabled: true }))).toBeDefined();
    expect(saveButton(app)!.props["aria-busy"]).toBe(true);
    wait.resolve(profile());
    await pending;
  });

  it("any edit takes the saved line away", async () => {
    const account = makeMe();
    const app = await open(account);
    const other = DIETS.findIndex((d) => d !== account.profile.diet);
    await app.fire(dietButton(app, other), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    expect(saved(app).length).toBeGreaterThan(0);
    await app.fire(app.get(by.type("input", { type: "number" })), "onChange", typed("999"));
    expect(saved(app)).toBe("");
    await app.fire(changeButton(app), "onClick");
    expect(saved(app)).toBe("");
  });

  it("after sign-up, the welcome line shows until the first save, and the address is cleaned afterwards", async () => {
    nav.search = "?welcome=1";
    const account = makeMe();
    const app = await open(account);
    const count = () => app.all((n) => n.type === "p" && String(n.props.className).includes("bg-orange-50")).length;
    expect(count()).toBe(1);
    await app.fire(dietButton(app, DIETS.findIndex((d) => d !== account.profile.diet)), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    expect(count()).toBe(0);
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace.mock.calls[0]![0]).toBe(window.location.pathname);
  });

  it("the welcome line shows for an account that never chose food, even without the sign-up link", async () => {
    const app = await open(makeMe({}, centre));
    expect(app.all((n) => n.type === "p" && String(n.props.className).includes("bg-orange-50"))).toHaveLength(1);
  });

  it("without the sign-up link a save does not touch the address", async () => {
    const account = makeMe();
    const app = await open(account);
    await app.fire(dietButton(app, DIETS.findIndex((d) => d !== account.profile.diet)), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("a failed save shows the reason in an alert with focus, keeping the edits", async () => {
    const failure = apiError(400, "INVALID_INPUT", "budget: Too high");
    const account = makeMe();
    const app = await open(account, () => {
      throw failure;
    });
    await app.fire(dietButton(app, DIETS.findIndex((d) => d !== account.profile.diet)), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    const alert = app.all(by.role("alert")).find((a) => app.text(a).length > 0)!;
    expect(app.text(alert)).toBe(formProblem(failure, ""));
    expect(app.isFocused(alert)).toBe(true);
    expect(saveButton(app)).toBeDefined();
  });

  it("a failure with no message uses the fallback", async () => {
    const app = await open(makeMe(), () => {
      throw "boom";
    });
    await app.fire(dietButton(app, 0), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    const text = app.all(by.role("alert")).map((a) => app.text(a)).join("");
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("boom");
  });

  it("when the place is outside the area, offers that city's centre and saves with it", async () => {
    const near = CITIES[3];
    let first = true;
    const app = await open(makeMe(), () => {
      if (first) {
        first = false;
        throw apiError(422, "OUT_OF_DELIVERY_AREA", "Outside", { nearest_city: near });
      }
      return profile({ city: near });
    });
    await app.fire(dietButton(app, 0), "onClick");
    await app.fire(profileForm(app), "onSubmit", submitEvent());
    const fix = app.within(app.all(by.role("alert")).find((a) => app.within(a, by.type("button")).length > 0)!, by.type("button"))[0]!;
    await app.fire(fix, "onClick");
    expect(saves()).toHaveLength(2);
    expect(saves()[1]![1]!.body).toMatchObject({ city: near, location: { source: "centre" } });
    expect(saved(app).length).toBeGreaterThan(0);
  });

  it("scrolls to the food card when the address ends in #food", async () => {
    const scroll = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/profile", search: "", hash: "#food" } });
    vi.stubGlobal("document", { getElementById: vi.fn(() => ({ scrollIntoView: scroll })) });
    await open();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("does nothing special for another hash, and copes with a missing card", async () => {
    const scroll = vi.fn();
    vi.stubGlobal("document", { getElementById: vi.fn(() => ({ scrollIntoView: scroll })) });
    await open();
    expect(scroll).not.toHaveBeenCalled();
    vi.stubGlobal("window", { location: { pathname: "/profile", search: "", hash: "#food" } });
    vi.stubGlobal("document", { getElementById: () => null });
    await expect(open()).resolves.toBeDefined();
  });
});
