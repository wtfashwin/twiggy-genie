// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }) }));

import { showWelcome } from "@/components/food-state";
import { pendingPickLabel, shouldRefocus } from "@/components/location-state";
import { PasswordChangeView } from "@/components/security-section";

describe("no message outlives what made it true", () => {
  it("the welcome line does not come back after a save, even when the page address still says welcome=1", () => {
    expect(showWelcome({ fromSignup: true, savedHere: false, foodSet: true })).toBe(true);
    expect(showWelcome({ fromSignup: true, savedHere: true, foodSet: true })).toBe(false);
    expect(showWelcome({ fromSignup: false, savedHere: false, foodSet: false })).toBe(true);
  });

  it("an out-of-area pick leaves no 'New place' line, a good one does", () => {
    const pick = { source: "pasted", lat: 0, lng: 0 } as const;
    expect(pendingPickLabel(pick, "Bengaluru", true)).toBeUndefined();
    expect(pendingPickLabel(pick, "Bengaluru", false)).toBe("Pinned location, Bengaluru");
    expect(pendingPickLabel(undefined, "Bengaluru", false)).toBeUndefined();
  });

  it("typing in either password field clears 'Password changed'", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const { container } = render(<PasswordChangeView state={{ kind: "done" }} onSubmit={() => undefined} onEdit={onEdit} />);
    const fields = [...container.querySelectorAll<HTMLInputElement>("input")];
    expect(fields).toHaveLength(2);
    for (const f of fields) await user.type(f, "x");
    expect(onEdit).toHaveBeenCalledTimes(fields.length);
  });

  it("focus returns to the Ask button only when the confirm group closes", () => {
    expect(shouldRefocus(true, false)).toBe(true);
    expect(shouldRefocus(false, false)).toBe(false);
    expect(shouldRefocus(false, true)).toBe(false);
  });
});
