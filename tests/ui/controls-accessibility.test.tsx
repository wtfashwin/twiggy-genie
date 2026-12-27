// @vitest-environment happy-dom
import { readFileSync } from "node:fs";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { LocationPicker } from "@/components/location-picker";
import { copy, IDLE_SEARCH, LocationPickerView, type Handlers, type ViewState } from "@/components/location-view";
import { reachLine } from "@/components/location-state";
import { Button, Input } from "@/components/ui";

const src = (p: string) => readFileSync(p, "utf8");
const onChange = vi.fn();
const city = "Bengaluru";
const place = () => <LocationPicker value={{ city, pick: undefined, addressLine: "" }} onChange={onChange} />;

beforeEach(() => {
  onChange.mockClear();
  vi.mocked(api).mockReset();
});

describe("shared controls are 44px and 16px", () => {
  it("every Button size has min-h-11 and text-base", () => {
    for (const size of ["sm", "md", "lg"] as const) {
      const { unmount } = render(<Button size={size}>x</Button>);
      const cls = screen.getByRole("button").className;
      expect(cls).toContain("min-h-11");
      expect(cls).toContain("text-base");
      unmount();
    }
  });
  it("Input is 44px high and 16px", () => {
    render(<Input />);
    const cls = screen.getByRole("textbox").className;
    expect(cls).toMatch(/(^|\s)h-11/);
    expect(cls).toContain("text-base");
  });
});

describe("chat controls reach 3:1 borders", () => {
  it("the prompt box, language select, chips, suggestions and quantity box avoid stone-200 and stone-300", () => {
    const page = src("src/app/chat/page.tsx");
    // Rules between sections (border-t) may stay light; anything that draws a control's edge may not.
    expect(page).not.toMatch(/rounded[\w-]* border border-stone-(200|300)(?![/\d])/);
    expect(page).toMatch(/<textarea[\s\S]*?border-stone-500/);
    expect(page).toMatch(/<select[\s\S]*?border-stone-500/);
    expect(src("src/components/chat/cart-panel.tsx")).not.toContain("rounded-md border border-stone-200");
  });
});

describe("login moves focus to its error", () => {
  it("shows the error in a focusable alert region", () => {
    const login = src("src/app/login/page.tsx");
    expect(login).toContain("<ErrorRegion");
  });
});

describe("a late search reply does not reopen its list after a place was chosen", () => {
  it("pasted coordinates win over a search still in flight", async () => {
    const user = userEvent.setup();
    let done!: (v: unknown) => void;
    vi.mocked(api).mockReturnValueOnce(new Promise((r) => (done = r)) as never);
    render(place());
    await user.type(screen.getByRole("combobox", { name: copy.searchLabel }), "indira");
    await user.click(screen.getByRole("button", { name: copy.searchButton }));
    await user.type(screen.getByLabelText(copy.coordsLabel), "12.9716, 77.5946");
    await user.click(screen.getByRole("button", { name: copy.coordsButton }));
    await act(async () => done({ results: [{ label: "x", lat: 1, lng: 2 }], attribution: "", provider_ok: true }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).toHaveBeenCalledWith({ pick: expect.objectContaining({ source: "pasted" }) });
  });
});

describe("a failed GPS try keeps the earlier pick", () => {
  it("does not clear the pick when the try starts", async () => {
    const user = userEvent.setup();
    const ask = vi.fn();
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition: ask } });
    try {
      render(place());
      await user.click(screen.getByRole("button", { name: copy.gps }));
      expect(ask).toHaveBeenCalledOnce();
      expect(onChange.mock.calls.some(([patch]) => "pick" in patch)).toBe(false);
    } finally {
      Reflect.deleteProperty(navigator, "geolocation");
    }
  });
});

describe("the out-of-area message is announced once", () => {
  it("the button sits outside the alert and the status line is not live then", () => {
    const n = () => undefined;
    const on: Handlers = { onCity: n, onGps: n, onQ: n, onSearch: n, onSearchKey: () => false, onResult: n, onCoords: n, onCoordsApply: n, onAddress: n, onCentre: n };
    const nearest = "Mumbai";
    const reach = { kind: "ok", reach: { serviceable: false, nearest_city: nearest, distance_km: 713 } } as unknown as ViewState["reach"];
    const { container } = render(<LocationPickerView city="Pune" addressLine="" on={on} state={{ gps: "idle", reach, q: "", search: IDLE_SEARCH, active: -1, coords: "" }} />);
    expect(container.querySelector('p[aria-live="off"]')).not.toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(reachLine((reach as { reach: Parameters<typeof reachLine>[0] }).reach));
    expect(alert.querySelector("button")).toBeNull();
    expect(screen.getByRole("button", { name: copy.sampleButton(nearest) })).toBeDefined();
  });
});

describe("header and food cards", () => {
  it("the nav is set apart from the brand and card text is top-aligned", () => {
    expect(src("src/components/nav.tsx")).toContain("sm:border-l");
    expect(src("src/components/profile-fields.tsx")).not.toMatch(/"grid min-h-11 gap-0\.5/);
  });
});
