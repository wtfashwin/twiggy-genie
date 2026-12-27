// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fontVariables = vi.hoisted(() => [] as string[]);
vi.mock("next/font/google", () => {
  const font = (o: { variable: string }) => (fontVariables.push(o.variable), { variable: `loaded${o.variable}` });
  return { Plus_Jakarta_Sans: font, Geist_Mono: font };
});
vi.mock("@vercel/analytics/next", () => ({ Analytics: () => <script data-analytics="" /> }));
const platform = vi.hoisted(() => ({ vercel: false }));
vi.mock("@/server/config", () => ({ onVercel: () => platform.vercel }));

import RootLayout, { metadata, viewport } from "@/app/layout";
import { VercelAnalytics } from "@/components/analytics";
import { redactAnalyticsUrl } from "@/lib/analytics";

const probe = <p>page body</p>;
/** The whole document as markup, read back through the browser's own parser. */
const page = () => new DOMParser().parseFromString(renderToStaticMarkup(RootLayout({ children: probe } as never)), "text/html");
beforeEach(() => {
  platform.vercel = false;
});

describe("root layout", () => {
  it("wraps the page in an English html document and keeps the page inside the body", () => {
    const doc = page();
    expect(doc.documentElement.getAttribute("lang")).toBe("en");
    expect(doc.body.textContent).toBe("page body");
  });

  it("loads the analytics script only when running on Vercel", () => {
    platform.vercel = false;
    expect(page().querySelectorAll("script")).toHaveLength(0);
    platform.vercel = true;
    expect(page().querySelectorAll("script")).toHaveLength(1);
  });

  it("gives the document a title, a description and a viewport that keeps zoom on", () => {
    expect(String(metadata.title).length).toBeGreaterThan(0);
    expect(String(metadata.description).length).toBeGreaterThan(0);
    expect(viewport.width).toBe("device-width");
    expect(viewport.maximumScale).toBeUndefined();
    expect(viewport.userScalable).toBeUndefined();
  });

  it("applies each loaded font to the document class", () => {
    const cls = page().documentElement.className;
    expect(fontVariables).toHaveLength(2);
    for (const variable of fontVariables) expect(cls).toContain(`loaded${variable}`);
  });
});

describe("analytics component", () => {
  it("strips page-view addresses with the shared redaction rule", () => {
    const element = VercelAnalytics() as unknown as { props: { beforeSend: unknown } };
    expect(element.props.beforeSend).toBe(redactAnalyticsUrl);
  });
});
