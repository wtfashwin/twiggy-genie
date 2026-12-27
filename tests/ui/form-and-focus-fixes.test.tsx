// @vitest-environment happy-dom
import { readFileSync } from "node:fs";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }), useSearchParams: () => new URLSearchParams() }));
// The picker asks the server whether a chosen point is deliverable; here it never answers.
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn(() => new Promise(() => undefined)) }));

import LoginPage from "@/app/login/page";
import SignupPage from "@/app/signup/page";
import { customCopy } from "@/components/food-state";
import { FoodFields } from "@/components/profile-fields";
import { coordsHelp, pickLabel } from "@/components/location-state";
import { IDLE_SEARCH, LocationPicker, LocationPickerView, type Handlers, type ViewState } from "@/components/location-picker";
import { copy as pickerCopy } from "@/components/location-view";
import { SaveBar } from "@/components/save-bar";
import { afterPasswordEdit, LogoutAllView } from "@/components/security-section";
import { Fence } from "@/components/ui";
import { onVercel } from "@/server/config";

const n = () => undefined;
const on: Handlers = { onCity: n, onGps: n, onQ: n, onSearch: n, onSearchKey: () => false, onResult: n, onCoords: n, onCoordsApply: n, onAddress: n, onCentre: n };
const base: ViewState = { gps: "idle", reach: { kind: "idle" }, q: "", search: IDLE_SEARCH, active: -1, coords: "" };

describe("form and focus fixes", () => {
  it("a failed GPS try after an earlier pick still says why", () => {
    render(<LocationPickerView city="Bengaluru" addressLine="" state={{ ...base, gps: "timeout", label: "Pinned location, Bengaluru" }} on={on} />);
    expect(screen.getByRole("alert").textContent).toBe(pickerCopy.gpsProblem.timeout);
  });

  it("an invalid pasted-coordinates Apply keeps the earlier pick and shows only the error", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const value = { city: "Bengaluru" as const, pick: { source: "gps", lat: 12.9, lng: 77.6 } as const, addressLine: "" };
    render(<LocationPicker value={value} onChange={onChange} />);
    await user.type(screen.getByLabelText(pickerCopy.coordsLabel), "not coordinates");
    await user.click(screen.getByRole("button", { name: pickerCopy.coordsButton }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(coordsHelp(pickLabel(value.pick, value.city)));
  });

  it("a password error goes as soon as the person types again, a finished message too", () => {
    expect(afterPasswordEdit({ kind: "error", message: "x", field: "new" })).toEqual({ kind: "idle" });
    expect(afterPasswordEdit({ kind: "done" })).toEqual({ kind: "idle" });
    expect(afterPasswordEdit({ kind: "busy" })).toEqual({ kind: "busy" });
  });

  it("a failed log-out-everywhere error takes focus like every other error", () => {
    const error = "We could not log you out everywhere.";
    const view = (message?: string) => <LogoutAllView confirming busy={false} error={message} onAsk={n} onCancel={n} onConfirm={n} />;
    const { rerender } = render(view());
    rerender(view(error));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(error);
    expect(alert.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(alert);
  });

  it("the fields are locked while a save runs, so typing cannot be lost to the reply", () => {
    const busy = render(<Fence busy>x</Fence>);
    expect(busy.container.querySelector("fieldset")!.disabled).toBe(true);
    busy.unmount();
    const idle = render(<Fence busy={false}>x</Fence>);
    expect(idle.container.querySelector("fieldset")!.disabled).toBe(false);
  });

  it("a held Save says why", () => {
    const held = render(<SaveBar busy={false} blocked />);
    expect(held.container.querySelector("p")?.textContent).toBe("Pick a place we deliver to, or use a sample address, to save.");
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
    held.unmount();
    const free = render(<SaveBar busy={false} blocked={false} />);
    expect(free.container.querySelector("p")).toBeNull();
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
  });

  it("the save bar height and the scroll padding come from one CSS variable", () => {
    expect(readFileSync("src/components/save-bar.tsx", "utf8")).toContain("var(--save-bar-h)");
    expect(readFileSync("src/app/globals.css", "utf8")).toMatch(/--save-bar-h:/);
    expect(readFileSync("src/app/globals.css", "utf8")).toMatch(/scroll-padding-bottom:[^;]*var\(--save-bar-h\)/);
  });

  it("the Vercel flag is read in config, not in the layout", () => {
    expect(onVercel({ VERCEL: "1" })).toBe(true);
    expect(onVercel({ VERCEL: "0" })).toBe(false);
    expect(onVercel({})).toBe(false);
    expect(readFileSync("src/app/layout.tsx", "utf8")).not.toContain("process.env");
  });

  it("'Type an allergy first.' goes as soon as the person types", async () => {
    const user = userEvent.setup();
    const value = { diet: "" as const, allergens: [], custom: [], budget: "" };
    render(<FoodFields value={value} foodSet={false} onChange={n} />);
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert").textContent).toContain(customCopy.empty);
    await user.type(screen.getByRole("textbox", { name: /add your own/i }), "x");
    expect(screen.getByRole("alert").textContent).not.toContain(customCopy.empty);
  });

  it("the login email has the same typing hints as sign-up", () => {
    const hints = (box: HTMLElement) => [box.getAttribute("inputmode"), box.getAttribute("autocapitalize"), box.getAttribute("spellcheck")];
    const login = render(<LoginPage />);
    const loginHints = hints(screen.getByLabelText("Email"));
    login.unmount();
    render(<SignupPage />);
    expect(loginHints).toEqual(hints(screen.getByLabelText("Email")));
    expect(loginHints).toEqual(["email", "none", "false"]);
  });

  it("tapping the typo fix puts focus back in the email field", async () => {
    const user = userEvent.setup();
    render(<SignupPage />);
    const box = screen.getByLabelText("Email");
    await user.type(box, "asha@gmial.com");
    await user.click(screen.getByRole("button", { name: /^(sign up|create)/i }));
    await user.click(screen.getByRole("button", { name: /use asha@gmail\.com/i }));
    expect((box as HTMLInputElement).value).toBe("asha@gmail.com");
    expect(document.activeElement).toBe(box);
  });
});
