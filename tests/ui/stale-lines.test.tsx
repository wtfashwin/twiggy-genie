import { type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React.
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }) }));

import { showWelcome } from "@/components/food-state";
import { pendingPickLabel, shouldRefocus } from "@/components/location-state";
import { PasswordChangeView } from "@/components/security-section";

type Node = ReactElement<{ children?: ReactNode; onChange?: (e: unknown) => void }>;
function inputs(node: ReactNode, found: Node[] = []): Node[] {
  if (Array.isArray(node)) node.forEach((n) => inputs(n, found));
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as Node;
    if (el.props.onChange) found.push(el);
    inputs(el.props.children, found);
  }
  return found;
}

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

  it("typing in either password field clears 'Password changed'", () => {
    hooks.slots = [];
    hooks.at = 0;
    const onEdit = vi.fn();
    const fields = inputs(PasswordChangeView({ state: { kind: "done" }, onSubmit: () => undefined, onEdit }));
    expect(fields).toHaveLength(2);
    for (const f of fields) f.props.onChange!({ target: { value: "x" } });
    expect(onEdit).toHaveBeenCalledTimes(2);
  });

  it("focus returns to the Ask button only when the confirm group closes", () => {
    expect(shouldRefocus(true, false)).toBe(true);
    expect(shouldRefocus(false, false)).toBe(false);
    expect(shouldRefocus(false, true)).toBe(false);
  });
});
