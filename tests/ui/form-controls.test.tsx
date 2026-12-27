import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));

import { PasswordField } from "@/components/password-input";
import { Button, Card, ErrorNote, Fence, Field, Group, inr, MeFailed, Select } from "@/components/ui";

import { by, field, mount, typed } from "./support/mini-dom";

describe("password field", () => {
  const render = (extra: Record<string, unknown> = {}) => mount(<PasswordField label="Secret word" {...extra} />);

  it("starts hidden, and the toggle reveals and hides it again without submitting", async () => {
    const app = render();
    expect(field(app, "Secret word").props.type).toBe("password");
    const toggle = app.get(by.type("button"));
    expect(toggle.props.type).toBe("button");
    expect(toggle.props["aria-pressed"]).toBe(false);
    await app.fire(toggle, "onClick");
    expect(field(app, "Secret word").props.type).toBe("text");
    expect(app.get(by.type("button")).props["aria-pressed"]).toBe(true);
    await app.fire(app.get(by.type("button")), "onClick");
    expect(field(app, "Secret word").props.type).toBe("password");
  });

  it("keeps the toggle name fixed while its state changes", async () => {
    const app = render();
    const before = app.get(by.type("button")).props["aria-label"];
    await app.fire(app.get(by.type("button")), "onClick");
    expect(app.get(by.type("button")).props["aria-label"]).toBe(before);
  });

  it("ties the hint to the input only when a hint is given", () => {
    const hint = "Eight characters or more.";
    const withHint = render({ hint });
    const input = field(withHint, "Secret word");
    const hintNode = withHint.get(by.text(hint));
    expect(input.props["aria-describedby"]).toBe(hintNode.props.id);
    expect(field(render(), "Secret word").props["aria-describedby"]).toBeUndefined();
  });

  it("passes typing through to the caller", async () => {
    const onChange = vi.fn();
    const app = render({ onChange });
    const value = "abc123";
    await app.fire(field(app, "Secret word"), "onChange", typed(value));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ target: { value } }));
  });
});

describe("shared form pieces", () => {
  it("button size changes padding and variant changes colour, and extra classes are kept", () => {
    const cls = (p: Record<string, unknown>) => String(mount(<Button {...p} />).get(by.type("button")).props.className);
    const sizes = (["sm", "md", "lg"] as const).map((size) => cls({ size }));
    expect(new Set(sizes).size).toBe(3);
    const variants = (["primary", "secondary", "ghost", "danger"] as const).map((variant) => cls({ variant }));
    expect(new Set(variants).size).toBe(4);
    expect(cls({ className: "extra-one" })).toContain("extra-one");
  });

  it("a card keeps its extra classes", () => {
    expect(String(mount(<Card className="mine" />).get(by.type("div")).props.className)).toContain("mine");
  });

  it("a field shows its hint only when it has one", () => {
    const hint = "Say it plainly.";
    expect(mount(<Field label="Name" hint={hint}><input /></Field>).text()).toContain(hint);
    expect(mount(<Field label="Name"><input /></Field>).all(by.type("span"))).toHaveLength(1);
  });

  it("a group has a legend and shows its hint only when it has one", () => {
    const hint = "Choose one.";
    const withHint = mount(<Group label="Pick" hint={hint}><i /></Group>);
    expect(withHint.text(withHint.get(by.type("legend")))).toBe("Pick");
    expect(withHint.text()).toContain(hint);
    expect(mount(<Group label="Pick"><i /></Group>).all(by.type("span"))).toHaveLength(0);
  });

  it("a fence disables everything inside while busy", () => {
    expect(mount(<Fence busy><i /></Fence>).get(by.type("fieldset")).props.disabled).toBe(true);
    expect(mount(<Fence busy={false}><i /></Fence>).get(by.type("fieldset")).props.disabled).toBe(false);
  });

  it("a select takes extra classes", () => {
    expect(String(mount(<Select className="wide" />).get(by.type("select")).props.className)).toContain("wide");
  });

  it("formats rupees with Indian digit grouping", () => {
    const amount = 1234567;
    expect(inr(amount)).toBe(`₹${amount.toLocaleString("en-IN")}`);
    expect(inr(amount)).toContain("12,34,567");
  });

  it("shows an error note and a retry that calls back", async () => {
    const retry = vi.fn();
    const app = mount(<MeFailed onRetry={retry} />);
    expect(app.get(by.role("alert"))).toBeDefined();
    await app.fire(app.get(by.type("button")), "onClick");
    expect(retry).toHaveBeenCalledTimes(1);
    expect(mount(<ErrorNote>oops</ErrorNote>).text()).toBe("oops");
  });
});
