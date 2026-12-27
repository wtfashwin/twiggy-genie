// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { PasswordField } from "@/components/password-input";
import { Button, Card, ErrorNote, Fence, Field, Group, inr, MeFailed, Select } from "@/components/ui";

describe("password field", () => {
  const label = "Secret word";
  const draw = (extra: Partial<ComponentProps<typeof PasswordField>> = {}) => render(<PasswordField label={label} {...extra} />);
  const box = () => screen.getByLabelText(label) as HTMLInputElement;
  const toggle = () => screen.getByRole("button") as HTMLButtonElement;

  it("starts hidden, and the toggle reveals and hides it again without submitting", async () => {
    const user = userEvent.setup();
    const submitted = vi.fn((e: Event) => e.preventDefault());
    render(
      <form onSubmit={(e) => submitted(e.nativeEvent)}>
        <PasswordField label={label} />
      </form>,
    );
    expect(box().type).toBe("password");
    expect(toggle().type).toBe("button");
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle());
    expect(box().type).toBe("text");
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle());
    expect(box().type).toBe("password");
    expect(submitted).not.toHaveBeenCalled();
  });

  it("keeps the toggle name fixed while its state changes", async () => {
    const user = userEvent.setup();
    draw();
    const before = toggle().getAttribute("aria-label");
    await user.click(toggle());
    expect(toggle().getAttribute("aria-label")).toBe(before);
  });

  it("ties the hint to the input only when a hint is given", () => {
    const hint = "Eight characters or more.";
    const withHint = draw({ hint });
    expect(box().getAttribute("aria-describedby")).toBe(screen.getByText(hint).id);
    withHint.unmount();
    draw();
    expect(box().hasAttribute("aria-describedby")).toBe(false);
  });

  it("passes typing through to the caller", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    draw({ onChange });
    const value = "abc123";
    await user.type(box(), value);
    expect(onChange).toHaveBeenCalledTimes(value.length);
    expect(onChange.mock.lastCall![0].target.value).toBe(value);
  });
});

describe("shared form pieces", () => {
  it("button size changes padding and variant changes colour, and extra classes are kept", () => {
    const cls = (p: ComponentProps<typeof Button>) => {
      const drawn = render(<Button {...p} />);
      const name = screen.getByRole("button").className;
      drawn.unmount();
      return name;
    };
    const sizes = (["sm", "md", "lg"] as const).map((size) => cls({ size }));
    expect(new Set(sizes).size).toBe(sizes.length);
    const variants = (["primary", "secondary", "ghost", "danger"] as const).map((variant) => cls({ variant }));
    expect(new Set(variants).size).toBe(variants.length);
    expect(cls({ className: "extra-one" })).toContain("extra-one");
  });

  it("a card keeps its extra classes", () => {
    const { container } = render(<Card className="mine" />);
    expect((container.firstElementChild as HTMLElement).className).toContain("mine");
  });

  it("a field shows its hint only when it has one", () => {
    const hint = "Say it plainly.";
    const withHint = render(<Field label="Name" hint={hint}><input /></Field>);
    expect(withHint.container.textContent).toContain(hint);
    withHint.unmount();
    const plain = render(<Field label="Name"><input /></Field>);
    expect(plain.container.querySelectorAll("span")).toHaveLength(1);
  });

  it("a group has a legend and shows its hint only when it has one", () => {
    const hint = "Choose one.";
    const withHint = render(<Group label="Pick" hint={hint}><i /></Group>);
    expect(withHint.container.querySelector("legend")!.textContent).toBe("Pick");
    expect(withHint.container.textContent).toContain(hint);
    withHint.unmount();
    const plain = render(<Group label="Pick"><i /></Group>);
    expect(plain.container.querySelectorAll("span")).toHaveLength(0);
  });

  it("a fence disables everything inside while busy", () => {
    const busy = render(<Fence busy><input /></Fence>);
    expect(busy.container.querySelector("fieldset")!.disabled).toBe(true);
    busy.unmount();
    const idle = render(<Fence busy={false}><input /></Fence>);
    expect(idle.container.querySelector("fieldset")!.disabled).toBe(false);
  });

  it("a select takes extra classes", () => {
    render(<Select className="wide" />);
    expect(screen.getByRole("combobox").className).toContain("wide");
  });

  it("formats rupees with Indian digit grouping", () => {
    const amount = 1234567;
    expect(inr(amount)).toBe(`₹${amount.toLocaleString("en-IN")}`);
    expect(inr(amount)).toContain("12,34,567");
  });

  it("shows an error note and a retry that calls back", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const failed = render(<MeFailed onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("We could not load your account");
    await user.click(screen.getByRole("button"));
    expect(retry).toHaveBeenCalledTimes(1);
    failed.unmount();
    const note = "oops";
    const { container } = render(<ErrorNote>{note}</ErrorNote>);
    expect(container.textContent).toBe(note);
  });
});
