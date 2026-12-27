// @vitest-environment happy-dom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, search: "", path: "/profile" };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.search) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));
// The picker has its own tests; here it is a handle for the page to be told a place was chosen.
const picked = vi.hoisted(() => ({ props: undefined as undefined | { onChange: (patch: object) => void; onBlocked: (b: boolean) => void; idleLine?: string } }));
vi.mock("@/components/location-picker", () => ({
  LocationPicker: (p: { onChange: (patch: object) => void; onBlocked: (b: boolean) => void; idleLine?: string }) => {
    picked.props = p;
    return <div data-testid="picker" data-idle={p.idleLine ?? ""} />;
  },
}));

import ProfilePage from "@/app/profile/page";
import { api } from "@/components/api";
import { formProblem } from "@/components/form-errors";
import { toProfileBody } from "@/components/profile-fields";
import { pickLabel, savedReachLine } from "@/components/location-state";
import { CITIES, DIETS } from "@/core/constants";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { me as makeMe, profile } from "./support/fixtures";

const centre = profile({ food_set: false, diet: "nonveg", allergens: [], untracked_allergens: [], budget_inr: undefined, deliver_to: { label: "City centre", city: CITIES[0], is_default: true } });

function serve(account: ReturnType<typeof makeMe>, save: Handler = () => profile()) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": () => account, "PUT /api/profile": save }) as never);
}
const open = async (account = makeMe(), save?: Handler) => {
  serve(account, save);
  const view = render(<ProfilePage />);
  await screen.findByText(account.account.email!);
  return view;
};
const text = () => document.body.textContent ?? "";
const profileForm = () => document.getElementById("profile-form") as HTMLFormElement;
const picker = () => screen.queryByTestId("picker");
const changeButton = () => document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
const saveButton = () => profileForm().querySelector<HTMLButtonElement>('button[type="submit"]');
const saves = () => vi.mocked(api).mock.calls.filter(([p, c]) => p === "/api/profile" && c?.method === "PUT");
const dietButton = (i: number) => profileForm().querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[i]!;
const savedLine = () => profileForm().querySelector<HTMLElement>('p[aria-live="polite"][tabindex="-1"]')!;
const saved = () => savedLine().textContent ?? "";
const welcomeLines = () => profileForm().querySelectorAll("p.bg-orange-50");
const otherDiet = (current: string) => DIETS.findIndex((d) => d !== current);
const alerts = () => screen.getAllByRole("alert");
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  user = userEvent.setup();
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  nav.search = "";
  picked.props = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("profile page: before the profile is shown", () => {
  it("shows a loading placeholder with a name, and no editor", () => {
    vi.mocked(api).mockImplementation(() => new Promise(() => undefined));
    render(<ProfilePage />);
    expect(String(screen.getByRole("status").getAttribute("aria-label")).length).toBeGreaterThan(0);
    expect(document.querySelectorAll("form")).toHaveLength(0);
  });

  it("offers a retry when the account cannot be loaded", async () => {
    let calls = 0;
    vi.mocked(api).mockImplementation((async () => {
      if (calls++ === 0) throw new Error("offline");
      return makeMe();
    }) as never);
    render(<ProfilePage />);
    await user.click(within(await screen.findByRole("alert")).getByRole("button"));
    expect(calls).toBe(2);
    await waitFor(() => expect(document.querySelectorAll("form").length).toBeGreaterThan(0));
  });

  it("shows the account email and the security section once loaded", async () => {
    const account = makeMe();
    await open(account);
    expect(text()).toContain(account.account.email!);
    expect(document.querySelectorAll("form")).toHaveLength(2);
  });
});

describe("profile page: the place card", () => {
  it("shows a saved place with its address and what delivers there", async () => {
    const account = makeMe();
    await open(account);
    const d = account.profile.deliver_to;
    expect(text()).toContain(d.label);
    expect(text()).toContain(d.address_line!);
    expect(text()).toContain(savedReachLine(d, d.pod)!);
    expect(picker()).toBeNull();
  });

  it("for the sample address, says so and does not claim a reach", async () => {
    await open(makeMe({}, centre));
    expect(text()).toContain(savedReachLine(centre.deliver_to, undefined)!);
    expect(text()).toContain(centre.deliver_to.label);
  });

  it("says nothing can be worked out when a saved place has no reach", async () => {
    const account = makeMe({}, profile({ deliver_to: { ...profile().deliver_to, pod: undefined } }));
    const first = await open(makeMe());
    const withReach = text();
    first.unmount();
    await open(account);
    expect(text()).not.toBe(withReach);
    expect(text()).not.toContain(savedReachLine(profile().deliver_to, profile().deliver_to.pod)!);
  });

  it("opening the picker hands it the saved reach line while the city is unchanged, and closing hides it", async () => {
    const account = makeMe();
    await open(account);
    await user.click(changeButton());
    expect(changeButton().getAttribute("aria-expanded")).toBe("true");
    const d = account.profile.deliver_to;
    expect(picker()!.getAttribute("data-idle")).toBe(savedReachLine(d, d.pod));
    act(() => picked.props!.onChange({ city: CITIES[2] }));
    expect(picker()!.getAttribute("data-idle")).toBe("");
    await user.click(changeButton());
    expect(picker()).toBeNull();
  });

  it("a chosen place is announced as pending until saved", async () => {
    const account = makeMe();
    await open(account);
    const pick = { source: "gps", lat: 1, lng: 2 } as const;
    await user.click(changeButton());
    act(() => picked.props!.onChange({ pick }));
    await user.click(changeButton());
    expect(text()).toContain(pickLabel(pick, account.profile.city));
  });

  it("a place outside the area holds Save, and closing the picker drops it and says so", async () => {
    await open();
    const pick = { source: "gps", lat: 1, lng: 2 } as const;
    await user.click(changeButton());
    act(() => picked.props!.onChange({ pick }));
    act(() => picked.props!.onBlocked(true));
    expect(saveButton()!.disabled).toBe(true);
    const before = text();
    await user.click(changeButton());
    expect(text()).not.toContain(pickLabel(pick, makeMe().profile.city));
    expect(text()).not.toBe(before);
    expect(saveButton()).toBeNull();
  });

  it("choosing another place after a hold releases Save", async () => {
    await open();
    await user.click(changeButton());
    act(() => picked.props!.onBlocked(true));
    act(() => picked.props!.onChange({ addressLine: "x" }));
    expect(saveButton()!.disabled).toBe(true);
    act(() => picked.props!.onChange({ pick: { source: "centre" } }));
    expect(saveButton()!.disabled).toBe(false);
  });
});

describe("profile page: saving", () => {
  it("the Save bar appears only when something changed, and goes when it is changed back", async () => {
    const account = makeMe();
    await open(account);
    expect(saveButton()).toBeNull();
    await user.click(dietButton(otherDiet(account.profile.diet)));
    expect(saveButton()).not.toBeNull();
    await user.click(dietButton(DIETS.indexOf(account.profile.diet)));
    expect(saveButton()).toBeNull();
  });

  it("sends the edited form, shows the saved line with focus, reloads the account and hides the bar", async () => {
    const account = makeMe();
    const next = profile({ diet: DIETS[0] === account.profile.diet ? DIETS[1] : DIETS[0] });
    await open(account, () => next);
    await user.click(dietButton(DIETS.indexOf(next.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    const body = saves()[0]![1]!.body;
    expect(body).toMatchObject({ diet: next.diet, city: account.profile.city });
    expect(body).toEqual(toProfileBody({ diet: next.diet, allergens: [...account.profile.allergens], custom: [...account.profile.untracked_allergens], city: account.profile.city, budget: String(account.profile.budget_inr), addressLine: account.profile.deliver_to.address_line ?? "" }, account.profile.deliver_to.address_line ?? ""));
    expect(document.activeElement).toBe(savedLine());
    expect(saveButton()).toBeNull();
    expect(vi.mocked(api).mock.calls.filter(([p]) => p === "/api/me").length).toBeGreaterThan(1);
  });

  it("while saving the fields are locked and the button says so", async () => {
    const wait = deferred<ReturnType<typeof profile>>();
    const account = makeMe();
    await open(account, () => wait.promise);
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(profileForm().querySelector("fieldset")!.disabled).toBe(true));
    expect(saveButton()!.getAttribute("aria-busy")).toBe("true");
    await act(async () => wait.resolve(profile()));
  });

  it("any edit takes the saved line away", async () => {
    const account = makeMe();
    await open(account);
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    const budget = profileForm().querySelector<HTMLInputElement>('input[type="number"]')!;
    await user.clear(budget);
    await user.type(budget, "999");
    expect(saved()).toBe("");
    await user.click(changeButton());
    expect(saved()).toBe("");
  });

  it("after sign-up, the welcome line shows until the first save, and the address is cleaned afterwards", async () => {
    nav.search = "?welcome=1";
    const account = makeMe();
    await open(account);
    expect(welcomeLines()).toHaveLength(1);
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(welcomeLines()).toHaveLength(0));
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace.mock.calls[0]![0]).toBe(nav.path);
  });

  it("the welcome line shows for an account that never chose food, even without the sign-up link", async () => {
    await open(makeMe({}, centre));
    expect(welcomeLines()).toHaveLength(1);
  });

  it("without the sign-up link a save does not touch the address", async () => {
    const account = makeMe();
    await open(account);
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("a failed save shows the reason in an alert with focus, keeping the edits", async () => {
    const failure = apiError(400, "INVALID_INPUT", "budget: Too high");
    const account = makeMe();
    await open(account, () => {
      throw failure;
    });
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(alerts().some((a) => (a.textContent ?? "").length > 0)).toBe(true));
    const alert = alerts().find((a) => (a.textContent ?? "").length > 0)!;
    expect(alert.textContent).toBe(formProblem(failure, ""));
    expect(document.activeElement).toBe(alert);
    expect(saveButton()).not.toBeNull();
  });

  it("a failure with no message uses the fallback", async () => {
    const account = makeMe();
    await open(account, () => {
      throw "boom";
    });
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    await waitFor(() => expect(alerts().map((a) => a.textContent).join("").length).toBeGreaterThan(0));
    expect(alerts().map((a) => a.textContent).join("")).not.toContain("boom");
  });

  it("when the place is outside the area, offers that city's centre and saves with it", async () => {
    const near = CITIES[3];
    let first = true;
    const account = makeMe();
    await open(account, () => {
      if (first) {
        first = false;
        throw apiError(422, "OUT_OF_DELIVERY_AREA", "Outside", { nearest_city: near });
      }
      return profile({ city: near });
    });
    await user.click(dietButton(otherDiet(account.profile.diet)));
    await user.click(saveButton()!);
    const region = await waitFor(() => {
      const found = alerts().find((a) => within(a).queryByRole("button"));
      if (!found) throw new Error("no alert with a button yet");
      return found;
    });
    await user.click(within(region).getByRole("button"));
    await waitFor(() => expect(saved().length).toBeGreaterThan(0));
    expect(saves()).toHaveLength(2);
    expect(saves()[1]![1]!.body).toMatchObject({ city: near, location: { source: "centre" } });
  });

  it("scrolls to the food card when the address ends in #food", async () => {
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    window.location.hash = "#food";
    await open();
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  });

  it("does nothing special for another hash, and copes with a missing card", async () => {
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    await open();
    expect(scroll).not.toHaveBeenCalled();
    window.location.hash = "#food";
    vi.spyOn(document, "getElementById").mockReturnValue(null);
    await open();
    await waitFor(() => expect(document.getElementById).toHaveBeenCalledWith("food"));
    expect(scroll).not.toHaveBeenCalled();
  });
});
