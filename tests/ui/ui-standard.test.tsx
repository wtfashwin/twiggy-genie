import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Nav } from "@/components/nav";
import { IDLE_SEARCH, LocationPickerView, type Handlers } from "@/components/location-picker";
import { PasswordField } from "@/components/password-input";
import { ErrorNote, Field, Group } from "@/components/ui";

vi.mock("next/navigation", () => ({ usePathname: () => "/profile", useRouter: () => ({ replace: () => undefined }) }));

describe("shared parts meet the UI standard", () => {
  it("error text is 16px, not 14px", () => {
    const h = renderToStaticMarkup(<ErrorNote>Nope</ErrorNote>);
    expect(h).toContain("text-base");
    expect(h).not.toContain("text-sm");
  });
  it("the header wraps instead of scrolling sideways and every link is a 44px target at 16px", () => {
    const h = renderToStaticMarkup(<Nav name="Asha" />);
    expect(h).toContain("flex-wrap");
    expect(h).not.toContain("text-sm");
    expect(h).toContain("min-h-11");
  });
  it("on a phone the header scrolls away instead of taking a third of the screen, and the brand is a 44px target", () => {
    const h = renderToStaticMarkup(<Nav name="Asha" />);
    expect(h).toContain("sm:sticky");
    expect(h).not.toMatch(/class="[^"]*(^|[\s"])sticky/);
    expect(h).toMatch(/class="[^"]*min-h-11[^"]*"[^>]*href="\/chat"/);
  });
  it("hint and helper text is 16px", () => {
    const n = () => undefined;
    const on: Handlers = { onCity: n, onGps: n, onQ: n, onSearch: n, onSearchKey: () => false, onResult: n, onCoords: n, onCoordsApply: n, onAddress: n, onCentre: n };
    const picker = renderToStaticMarkup(
      <LocationPickerView city="Pune" addressLine="" on={on} state={{ gps: "idle", reach: { kind: "idle" }, q: "", search: { ...IDLE_SEARCH, attribution: "Search by Photon." }, active: -1, coords: "" }} />,
    );
    const fields = renderToStaticMarkup(
      <>
        <Field label="Budget" hint="A hint">
          <input />
        </Field>
        <Group label="Diet" hint="Another hint">
          <input />
        </Group>
        <PasswordField label="Password" hint="A password hint" value="" onChange={n} autoComplete="new-password" />
      </>,
    );
    for (const h of [picker, fields]) expect(h).not.toContain("text-sm");
  });
});
