import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { LogoutAllView, PasswordChangeView, SecuritySection } from "@/components/security-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }) }));

const noop = () => undefined;

describe("security section", () => {
  it("shows the password rule before typing and both actions", () => {
    const html = renderToStaticMarkup(<SecuritySection />);
    expect(html).toContain("Change password");
    expect(html).toContain("Use 8 or more characters.");
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain("Log out of all devices");
  });

  it("asks before logging out everywhere and says tokens stay", () => {
    const html = renderToStaticMarkup(<LogoutAllView confirming busy={false} onAsk={noop} onCancel={noop} onConfirm={noop} />);
    expect(html).toContain("API tokens");
    expect(html).toContain("stay");
    expect(html).toContain('href="/connect"');
    expect(html).toContain("Yes, log out everywhere");
    expect(html).toContain("Cancel");
  });

  it("success says other devices were signed out, in a live region", () => {
    const html = renderToStaticMarkup(<PasswordChangeView state={{ kind: "done" }} onSubmit={noop} />);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Other devices were signed out.");
  });

  it("an error is an alert that says what to do", () => {
    const html = renderToStaticMarkup(<PasswordChangeView state={{ kind: "error", message: "Current password is wrong", field: "current" }} onSubmit={noop} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Current password is wrong");
  });
});
