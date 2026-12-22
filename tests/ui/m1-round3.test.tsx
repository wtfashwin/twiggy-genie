import { readFileSync } from "node:fs";

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: slots in call order, effects never run.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(init: T | (() => T)) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = typeof init === "function" ? (init as () => T)() : init;
    return [hooks.slots[k] as T, (v: T | ((p: T) => T)) => void (hooks.slots[k] = typeof v === "function" ? (v as (p: T) => T)(hooks.slots[k] as T) : v)];
  },
  useRef: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = { current: init };
    return hooks.slots[k];
  },
  useEffect: () => undefined,
}));
vi.mock("@/components/api", () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock("@/core/constants", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/core/constants")>()), SEARCH_QUERY_MIN: 1 }));

import { api } from "@/components/api";
import { LocationPicker } from "@/components/location-picker";
import { IDLE_SEARCH, LocationPickerView, type Handlers, type ViewState } from "@/components/location-view";
import { Button, Input } from "@/components/ui";

const src = (p: string) => readFileSync(p, "utf8");
const onChange = vi.fn();
function render(): { on: Handlers; state: ViewState } {
  hooks.at = 0;
  const el = LocationPicker({ value: { city: "Bengaluru", pick: undefined, addressLine: "" }, onChange }) as unknown as { props: { on: Handlers; state: ViewState } };
  return el.props;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  hooks.slots = [];
  onChange.mockClear();
  vi.mocked(api).mockReset();
});

describe("shared controls are 44px and 16px", () => {
  it("every Button size has min-h-11 and text-base", () => {
    for (const size of ["sm", "md", "lg"] as const) {
      const h = renderToStaticMarkup(<Button size={size}>x</Button>);
      expect(h).toContain("min-h-11");
      expect(h).toContain("text-base");
    }
  });
  it("Input is 44px high and 16px", () => {
    const h = renderToStaticMarkup(<Input />);
    expect(h).toMatch(/(^|[\s"])h-11/);
    expect(h).toContain("text-base");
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
    let done!: (v: unknown) => void;
    vi.mocked(api).mockReturnValueOnce(new Promise((r) => (done = r)) as never);
    render().on.onQ("indira");
    void render().on.onSearch();
    render().on.onCoords("12.9716, 77.5946");
    render().on.onCoordsApply();
    done({ results: [{ label: "x", lat: 1, lng: 2 }], attribution: "", provider_ok: true });
    await flush();
    expect(render().state.search.results).toEqual([]);
  });
});

describe("a failed GPS try keeps the earlier pick", () => {
  it("does not clear the pick when the try starts", () => {
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: () => undefined } });
    render().on.onGps();
    expect(onChange.mock.calls.some(([patch]) => "pick" in patch)).toBe(false);
  });
});

describe("the out-of-area message is announced once", () => {
  it("the button sits outside the alert and the status line is not live then", () => {
    const n = () => undefined;
    const on: Handlers = { onCity: n, onGps: n, onQ: n, onSearch: n, onSearchKey: () => false, onResult: n, onCoords: n, onCoordsApply: n, onAddress: n, onCentre: n };
    const reach = { kind: "ok", reach: { serviceable: false, nearest_city: "Mumbai", distance_km: 713 } } as unknown as ViewState["reach"];
    const h = renderToStaticMarkup(<LocationPickerView city="Pune" addressLine="" on={on} state={{ gps: "idle", reach, q: "", search: IDLE_SEARCH, active: -1, coords: "" }} />);
    expect(h).toContain('aria-live="off"');
    const alert = h.match(/<div role="alert">(.*?)<\/div>/)![1]!;
    expect(alert).toContain("We do not deliver to this spot yet");
    expect(alert).not.toContain("<button");
  });
});

describe("header and food cards", () => {
  it("the nav is set apart from the brand and card text is top-aligned", () => {
    expect(src("src/components/nav.tsx")).toContain("sm:border-l");
    expect(src("src/components/profile-fields.tsx")).not.toMatch(/"grid min-h-11 gap-0\.5/);
  });
});
