import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);

import Home from "@/app/page";

import { by, mount } from "./support/mini-dom";
import { routeExists } from "./support/routes";

describe("home page", () => {
  const app = mount(<Home />);

  it("every link on the page leads to a page that exists", () => {
    const links = app.all(by.type("a"));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(routeExists(String(link.props.href)), String(link.props.href)).toBe(true);
  });

  it("offers both ways in: sign up and log in", () => {
    const hrefs = app.all(by.type("a")).map((l) => l.props.href);
    for (const route of ["/signup", "/login"]) expect(hrefs).toContain(route);
  });

  it("has one main heading and a numbered card per step, each with a title and a sentence", () => {
    expect(app.all(by.type("h1"))).toHaveLength(1);
    const steps = app.all(by.type("h2"));
    expect(steps.length).toBeGreaterThan(0);
    steps.forEach((title, i) => {
      expect(app.text(title).length).toBeGreaterThan(0);
      const card = app.all((n) => n.type === "div" && n.children.includes(title))[0]!;
      expect(app.text(card)).toContain(String(i + 1));
      expect(app.all((n) => n.type === "p" && card.children.includes(n)).map((p) => app.text(p)).join("").length).toBeGreaterThan(0);
    });
  });

  it("hides the sample chat from assistive tech, since it is only a picture", () => {
    expect(app.all((n) => n.props["aria-hidden"] === true && n.type === "div").length).toBeGreaterThan(0);
  });
});
