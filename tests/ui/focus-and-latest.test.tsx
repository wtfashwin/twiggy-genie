import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { focusWhen, ErrorRegion } from "@/components/use-focus";
import { createLatest, searchFoundLine } from "@/components/location-state";
import { SaveBar } from "@/components/save-bar";

describe("latest wins", () => {
  it("a search reply that arrives after a newer search is dropped", async () => {
    const latest = createLatest();
    const shown: string[] = [];
    const run = async (text: string, delay: number) => {
      const mine = latest.begin();
      await new Promise((r) => setTimeout(r, delay));
      if (latest.current(mine)) shown.push(text);
    };
    await Promise.all([run("old", 30), run("new", 1)]);
    expect(shown).toEqual(["new"]);
  });
  it("invalidate drops a reply that is still on its way", () => {
    const latest = createLatest();
    const t = latest.begin();
    latest.invalidate();
    expect(latest.current(t)).toBe(false);
  });
});

describe("focus on error", () => {
  it("focuses the node only when there is an error", () => {
    const node = { focus: vi.fn() };
    focusWhen(node, undefined);
    expect(node.focus).not.toHaveBeenCalled();
    focusWhen(node, { message: "x" });
    expect(node.focus).toHaveBeenCalledTimes(1);
    focusWhen(null, "x");
  });
  it("the error region is an alert that can take focus", () => {
    const h = renderToStaticMarkup(<ErrorRegion error="x">hi</ErrorRegion>);
    expect(h).toContain('role="alert"');
    expect(h).toContain('tabindex="-1"');
  });
});

describe("save bar", () => {
  it("holds Save back while the place is out of area or a save is running", () => {
    expect(renderToStaticMarkup(<SaveBar busy={false} blocked />)).toMatch(/<button[^>]*disabled=""/);
    expect(renderToStaticMarkup(<SaveBar busy blocked={false} />)).toMatch(/<button[^>]*disabled=""/);
    expect(renderToStaticMarkup(<SaveBar busy={false} blocked={false} />)).not.toMatch(/<button[^>]*disabled=""/);
  });
});

describe("search result count", () => {
  it("says how many places were found, in plain words", () => {
    expect(searchFoundLine(1)).toBe("1 place found. Pick it.");
    expect(searchFoundLine(3)).toBe("3 places found. Pick one.");
  });
});
