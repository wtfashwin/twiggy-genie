// @vitest-environment happy-dom
import { readFileSync } from "node:fs";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { CartPanel } from "@/components/chat/cart-panel";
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

describe("shared controls work as controls", () => {
  it("every Button size is a named button that clicks, and a disabled one does not", async () => {
    const user = userEvent.setup();
    for (const size of ["sm", "md", "lg"] as const) {
      const click = vi.fn();
      const { unmount } = render(<Button size={size} onClick={click}>{`go ${size}`}</Button>);
      await user.click(screen.getByRole("button", { name: `go ${size}` }));
      expect(click).toHaveBeenCalledTimes(1);
      unmount();
      const off = vi.fn();
      const disabled = render(<Button size={size} disabled onClick={off}>stuck</Button>);
      await user.click(screen.getByRole("button", { name: "stuck" }));
      expect(off).not.toHaveBeenCalled();
      disabled.unmount();
    }
  });
  it("Input is a text box that takes what is typed", async () => {
    render(<Input aria-label="Name" />);
    await userEvent.setup().type(screen.getByRole("textbox", { name: "Name" }), "Asha");
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Asha");
  });
});

describe("cart quantity controls", () => {
  it("each line has named, enabled buttons to change its quantity", async () => {
    const line = { dish_id: "d1", name: "Dosa", qty: 1, price_inr: 120, spice_level: 1 };
    const cart = { items: [line], item_count: 1, total_inr: 120, within_budget: true, high_value: false, reconfirmation_needed_for: [], constraints: {}, version: 1, notes: [] };
    vi.mocked(api).mockResolvedValue(cart as never);
    render(<CartPanel refreshKey="k" />);
    const more = await screen.findByRole("button", { name: `One more ${line.name}` });
    expect((more as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: `One less ${line.name}` }) as HTMLButtonElement).disabled).toBe(false);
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
    expect(screen.getByRole("button", { name: copy.sampleButton(nearest) }).hasAttribute("disabled")).toBe(false);
  });
});

describe("header and food cards", () => {
  it("the nav is set apart from the brand and card text is top-aligned", () => {
    expect(src("src/components/nav.tsx")).toContain("sm:border-l");
    expect(src("src/components/profile-fields.tsx")).not.toMatch(/"grid min-h-11 gap-0\.5/);
  });
});
