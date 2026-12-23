import { readFileSync } from "node:fs";

import { type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: state survives between calls until reset.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = init;
    return [hooks.slots[k] as T, (v: T) => void (hooks.slots[k] = v)];
  },
  useRef: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = { current: init };
    return hooks.slots[k];
  },
  useEffect: () => undefined,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }), useSearchParams: () => new URLSearchParams() }));

import { Fence } from "@/components/ui";
import { FoodFields } from "@/components/profile-fields";
import { IDLE_SEARCH, LocationPickerView, type Handlers, type ViewState } from "@/components/location-picker";
import { LocationPicker } from "@/components/location-picker";
import { SaveBar } from "@/components/save-bar";
import { afterPasswordEdit, LogoutAllView } from "@/components/security-section";
import { onVercel } from "@/server/config";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function find(node: ReactNode, test: (el: El) => boolean, found: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => find(n, test, found));
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as El;
    if (test(el)) found.push(el);
    find(el.props.children, test, found);
  }
  return found;
}
const reset = () => {
  hooks.slots = [];
  hooks.at = 0;
};
const text = (el: El) => (typeof el.props.children === "string" ? el.props.children : "");

const n = () => undefined;
const on: Handlers = { onCity: n, onGps: n, onQ: n, onSearch: n, onSearchKey: () => false, onResult: n, onCoords: n, onCoordsApply: n, onAddress: n, onCentre: n };
const base: ViewState = { gps: "idle", reach: { kind: "idle" }, q: "", search: IDLE_SEARCH, active: -1, coords: "" };

describe("form and focus fixes", () => {
  it("a failed GPS try after an earlier pick still says why", () => {
    const h = renderToStaticMarkup(<LocationPickerView city="Bengaluru" addressLine="" state={{ ...base, gps: "timeout", label: "Pinned location, Bengaluru" }} on={on} />);
    expect(h).toContain("Finding you took too long");
    expect(h).toContain('role="alert"');
  });

  it("an invalid pasted-coordinates Apply keeps the earlier pick and shows only the error", () => {
    reset();
    const onChange = vi.fn();
    const value = { city: "Bengaluru" as const, pick: { source: "gps", lat: 12.9, lng: 77.6 } as const, addressLine: "" };
    const view = () => {
      hooks.at = 0;
      return LocationPicker({ value, onChange }) as El;
    };
    (view().props.on as Handlers).onCoords("not coordinates");
    (view().props.on as Handlers).onCoordsApply();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a password error goes as soon as the person types again, a finished message too", () => {
    expect(afterPasswordEdit({ kind: "error", message: "x", field: "new" })).toEqual({ kind: "idle" });
    expect(afterPasswordEdit({ kind: "done" })).toEqual({ kind: "idle" });
    expect(afterPasswordEdit({ kind: "busy" })).toEqual({ kind: "busy" });
  });

  it("a failed log-out-everywhere error takes focus like every other error", () => {
    const html = renderToStaticMarkup(<LogoutAllView confirming busy={false} error="We could not log you out everywhere." onAsk={n} onCancel={n} onConfirm={n} />);
    expect(html).toMatch(/<div[^>]*tabindex="-1"[^>]*role="alert"[^>]*>(<p[^>]*>)?We could not log you out/);
  });

  it("the fields are locked while a save runs, so typing cannot be lost to the reply", () => {
    expect(renderToStaticMarkup(<Fence busy>x</Fence>)).toContain("disabled");
    expect(renderToStaticMarkup(<Fence busy={false}>x</Fence>)).not.toContain("disabled");
  });

  it("a held Save says why", () => {
    expect(renderToStaticMarkup(<SaveBar busy={false} blocked />)).toContain("Pick a place we deliver to, or use a sample address, to save.");
    expect(renderToStaticMarkup(<SaveBar busy={false} blocked={false} />)).not.toContain("city centre");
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

  it("'Type an allergy first.' goes as soon as the person types", () => {
    reset();
    const value = { diet: "" as const, allergens: [], custom: [], budget: "" };
    const render = () => {
      hooks.at = 0;
      return FoodFields({ value, foodSet: false, onChange: n }) as El;
    };
    const tree = () => render();
    find(tree(), (e) => text(e) === "Add").forEach((b) => (b.props.onClick as () => void)());
    expect(JSON.stringify(find(tree(), (e) => e.props.role === "alert").map((e) => e.props.children))).toContain("Type an allergy first.");
    const input = find(tree(), (e) => e.props.id === "custom-allergy")[0];
    (input.props.onChange as (e: unknown) => void)({ target: { value: "x" } });
    expect(JSON.stringify(find(tree(), (e) => e.props.role === "alert").map((e) => e.props.children))).not.toContain("Type an allergy first.");
  });

  it("the chat Edit link is 44px wide and the prompt placeholder is a solid colour", () => {
    const page = readFileSync("src/app/chat/page.tsx", "utf8");
    expect(page).toMatch(/href="\/profile"[^>]*min-w-11/);
    expect(page).toMatch(/placeholder=\{inputExample\([^)]*\)\}[\s\S]{0,40}className="[^"]*placeholder:text-stone-600/);
  });

  it("the login email has the same typing hints as sign-up", () => {
    const login = readFileSync("src/app/login/page.tsx", "utf8");
    expect(login).toContain('inputMode="email"');
    expect(login).toContain('autoCapitalize="none"');
    expect(login).toContain("spellCheck={false}");
  });

  it("tapping the typo fix puts focus back in the email field", () => {
    const signup = readFileSync("src/app/signup/page.tsx", "utf8");
    expect(signup).toMatch(/setEmail\(emailFix\);[\s\S]{0,80}emailRef\.current\?\.focus\(\)/);
  });
});
