// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ router: { replace: () => undefined } }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router }));
// The sign-up page asks whether a session is live; here it never answers, so the form stays.
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn(() => new Promise(() => undefined)) }));

import SignupPage from "@/app/signup/page";
import { holdForEmailFix } from "@/components/form-errors";
import type { FoodValue } from "@/components/food-state";
import { FoodFields } from "@/components/profile-fields";

const food: FoodValue = { diet: "veg", allergens: [], custom: [], budget: "" };
const customBox = () => screen.getByRole("textbox", { name: /add your own/i });
const add = () => screen.getByRole("button", { name: "Add" });

describe("adding a custom allergy", () => {
  it("returns focus to the emptied field, so the next one can be typed straight away", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FoodFields value={food} foodSet onChange={onChange} />);
    await user.type(customBox(), "mushroom");
    await user.click(add());
    expect(onChange).toHaveBeenCalled();
    expect((customBox() as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(customBox());
  });

  it("does not move focus when the add fails", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FoodFields value={food} foodSet onChange={onChange} />);
    await user.click(add()); // empty text
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(customBox());
  });
});

describe("the sign-up typo hint", () => {
  it("moves focus to the fix button when the hint appears on submit", async () => {
    const user = userEvent.setup();
    const typo = "ana@gmial.com";
    const fixed = holdForEmailFix(typo, undefined)!;
    render(<SignupPage />);
    await user.type(screen.getByLabelText(/^email/i), typo);
    await user.click(screen.getByRole("button", { name: /create account/i }));
    const fix = screen.getByRole("button", { name: /^use /i });
    expect(fix.textContent).toContain(fixed);
    expect(document.activeElement).toBe(fix);
  });
});
