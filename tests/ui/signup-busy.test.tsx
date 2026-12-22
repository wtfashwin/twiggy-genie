import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: slots in call order, effects never run.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = init;
    return [hooks.slots[k] as T, (v: T) => void (hooks.slots[k] = v)];
  },
  useRef: <T,>(init: T) => ({ current: init }),
  useEffect: () => undefined,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }) }));
const apiMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/api", () => ({ api: apiMock, ApiError: class extends Error {} }));

import SignupPage from "@/app/signup/page";

const render = () => {
  hooks.at = 0;
  return renderToStaticMarkup(SignupPage() as never);
};
beforeEach(() => {
  hooks.slots = [];
  apiMock.mockReset();
});

describe("sign-up while the profile page is opening", () => {
  it("says nothing before sign-up", () => {
    expect(render()).not.toContain("Account created");
  });

  it("after the account is made, keeps the button disabled and says what is happening", async () => {
    apiMock.mockResolvedValue({});
    render();
    // submit is the form's onSubmit; reach it through the rendered element's props.
    hooks.at = 0;
    const form = findForm(SignupPage());
    await form.props.onSubmit({ preventDefault: () => undefined });
    const html = render();
    expect(html).toContain("Account created. Opening your profile…");
    expect(html).toContain('disabled=""');
    expect(html).toMatch(/role="status"/);
  });

  it("leaves the checks to the page's own messages, not the browser's bubble", () => {
    expect(render()).toContain('noValidate=""');
  });

  it("a failed sign-up shows no opening line and enables the button again", async () => {
    apiMock.mockRejectedValue(new Error("x"));
    hooks.at = 0;
    await findForm(SignupPage()).props.onSubmit({ preventDefault: () => undefined });
    const html = render();
    expect(html).not.toContain("Account created");
    expect(html).not.toContain('disabled=""');
  });
});

type El = { type?: unknown; props?: { children?: unknown; onSubmit?: (e: unknown) => Promise<void> | void } };
function findForm(node: unknown): { props: { onSubmit: (e: unknown) => Promise<void> } } {
  const el = node as El;
  if (el?.type === "form") return el as never;
  const kids = el?.props?.children;
  for (const k of Array.isArray(kids) ? kids : [kids]) {
    if (k && typeof k === "object") {
      const hit = (() => {
        try {
          return findForm(k);
        } catch {
          return undefined;
        }
      })();
      if (hit) return hit;
    }
  }
  throw new Error("no form");
}
