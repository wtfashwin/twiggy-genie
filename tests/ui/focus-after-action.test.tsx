import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: slots in call order, effects run at once.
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
  useEffect: (fn: () => void) => void fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }) }));
// The sign-up page asks whether a session is live; here it never answers, so the form stays.
vi.mock("@/components/api", () => ({ api: vi.fn(() => new Promise(() => undefined)), ApiError: class extends Error {} }));

import { FoodFields } from "@/components/profile-fields";
import SignupPage from "@/app/signup/page";

type El = { type?: unknown; ref?: { current: unknown }; props?: Record<string, unknown> };
function find(node: unknown, pred: (el: El) => boolean): El | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = find(n, pred);
      if (hit) return hit;
    }
    return undefined;
  }
  const el = node as El;
  if (pred(el)) return el;
  return find(el.props?.children, pred);
}
const refOf = (el: El) => (el.props?.ref ?? el.ref) as { current: unknown };

beforeEach(() => {
  hooks.slots = [];
  hooks.at = 0;
});

describe("adding a custom allergy", () => {
  it("returns focus to the emptied field, so the next one can be typed straight away", () => {
    const onChange = vi.fn();
    const tree = () => {
      hooks.at = 0;
      return FoodFields({ value: { diet: "veg", allergens: [], custom: [], budget: "" }, foodSet: true, onChange });
    };
    const field = () => find(tree(), (e) => e.props?.id === "custom-allergy")!;
    const focus = vi.fn();
    refOf(field()).current = { focus };
    (field().props!.onChange as (e: unknown) => void)({ target: { value: "mushroom" } });
    const add = find(tree(), (e) => e.props?.onClick !== undefined && e.props?.variant === "secondary")!;
    (add.props!.onClick as () => void)();
    expect(onChange).toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("does not move focus when the add fails", () => {
    const tree = () => {
      hooks.at = 0;
      return FoodFields({ value: { diet: "veg", allergens: [], custom: [], budget: "" }, foodSet: true, onChange: vi.fn() });
    };
    const focus = vi.fn();
    refOf(find(tree(), (e) => e.props?.id === "custom-allergy")!).current = { focus };
    const add = find(tree(), (e) => e.props?.onClick !== undefined && e.props?.variant === "secondary")!;
    (add.props!.onClick as () => void)(); // empty text
    expect(focus).not.toHaveBeenCalled();
  });
});

describe("the sign-up typo hint", () => {
  it("moves focus to the fix button when the hint appears on submit", async () => {
    const tree = () => {
      hooks.at = 0;
      return SignupPage();
    };
    const emailInput = () => find(tree(), (e) => e.props?.type === "email")!;
    (emailInput().props!.onChange as (e: unknown) => void)({ target: { value: "ana@gmial.com" } });
    const form = find(tree(), (e) => e.type === "form")!;
    await (form.props!.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => undefined });
    const fixButton = () => find(tree(), (e) => e.type === "button" && String(e.props?.children).includes("Use "))!;
    const focus = vi.fn();
    refOf(fixButton()).current = { focus };
    tree(); // effects run on this render
    expect(focus).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(tree() as never)).toContain("ana@gmail.com");
  });
});
