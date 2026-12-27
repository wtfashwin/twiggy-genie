// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import Home from "@/app/page";

import { routeExists } from "./support/routes";

describe("home page", () => {
  beforeEach(() => {
    render(<Home />);
  });

  it("every link on the page leads to a page that exists", () => {
    const links = screen.getAllByRole("link");
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(routeExists(link.getAttribute("href")!), link.getAttribute("href")!).toBe(true);
  });

  it("offers both ways in: sign up and log in", () => {
    const hrefs = screen.getAllByRole("link").map((l) => l.getAttribute("href"));
    for (const route of ["/signup", "/login"]) expect(hrefs).toContain(route);
  });

  it("has one main heading and a numbered card per step, each with a title and a sentence", () => {
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const steps = screen.getAllByRole("heading", { level: 2 });
    expect(steps.length).toBeGreaterThan(0);
    steps.forEach((title, i) => {
      expect(title.textContent!.length).toBeGreaterThan(0);
      const card = title.closest("div")!;
      expect(card.textContent).toContain(String(i + 1));
      const sentences = Array.from(card.querySelectorAll("p")).map((p) => p.textContent).join("");
      expect(sentences.length).toBeGreaterThan(0);
    });
  });

  it("hides the sample chat from assistive tech, since it is only a picture", () => {
    expect(document.querySelectorAll('div[aria-hidden="true"]').length).toBeGreaterThan(0);
  });
});
