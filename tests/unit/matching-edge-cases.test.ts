import { afterEach, describe, expect, it, vi } from "vitest";

import { nameMentions } from "@/core/allergens";
import { suggestEmailFix } from "@/core/email";
import { dice, resolveName } from "@/core/fuzzy";
import { buildPodIndex, inReach, type PodRes } from "@/core/pods";
import { dishWords, parseCuisine } from "@/core/tags";
import { singular } from "@/core/text";
import { CUISINES } from "@/core/constants";
import { resetConfig } from "@/server/config";
import { evalRunnerAllowed } from "@/server/guard";
import { originFromHeaders } from "@/server/public-site";

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
});

describe("allergen named in a dish name", () => {
  it("matches nothing for an allergen that has no readable word", () => {
    expect(nameMentions("Peanut Chaat", "")).toBe(false);
    expect(nameMentions("Peanut Chaat", " - _ ")).toBe(false);
  });

  it("still matches a real word in singular or plural", () => {
    expect(nameMentions("Mushroom Soup", "mushrooms")).toBe(true);
  });
});

describe("email typo suggestions", () => {
  it("leaves a domain without a dot alone instead of reading a top-level part", () => {
    expect(suggestEmailFix("asha@localhost")).toBeUndefined();
  });
});

describe("restaurant name matching", () => {
  const names = (list: string[]) => list.map((name) => ({ name }));

  it("resolves nothing for a blank query", () => {
    expect(resolveName("  !! ", names(["Dosa Junction"]), (x) => x.name)).toEqual({ ranked: [] });
  });

  it("scores two identical blank strings as identical", () => {
    expect(dice("", "")).toBe(1);
  });

  it("resolves a close spelling when it is the only restaurant", () => {
    const items = names(["Dosa Junction"]);
    const out = resolveName(`${items[0]!.name}s`, items, (x) => x.name);
    expect(out.match).toBe(items[0]);
    expect(out.ranked).toHaveLength(1);
  });

  it("resolves a close spelling when the runner-up is clearly behind, but not when it is close", () => {
    const far = names(["Dosa Junction", "Pizza Palace"]);
    expect(resolveName(`${far[0]!.name}s`, far, (x) => x.name).match).toBe(far[0]);
    const near = names(["Dosa Junction", "Dosa Junctionz"]);
    expect(resolveName("Dosa Junctions", near, (x) => x.name).match).toBeUndefined();
  });

  it("works with names that carry no digits at all", () => {
    const items = names(["Dosa Junction", "Idli Corner"]);
    expect(resolveName("order from Idli Corner", items, (x) => x.name).match).toBe(items[1]);
  });

  it("does not resolve a fuzzy match whose numbers disagree", () => {
    const items = names(["Spice Kitchen 79"]);
    expect(resolveName("spice kitchen 7", items, (x) => x.name).match).toBeUndefined();
  });
});

describe("pods", () => {
  const RES: PodRes = { cell: 8, pod: 7 };

  it("lists restaurants at the same distance in id order", () => {
    const at = { lat: 18.52, lng: 73.85 };
    const ids = ["R900", "R100", "R500"];
    const index = buildPodIndex(ids.map((id) => ({ id, ...at })), RES);
    expect(inReach(index, at, 1).map((x) => x.restaurant.id)).toEqual([...ids].sort());
  });

  it("finds nothing near a point when no restaurant is stored anywhere near it", () => {
    const index = buildPodIndex([], RES);
    expect(inReach(index, { lat: 18.52, lng: 73.85 }, 15)).toEqual([]);
  });
});

describe("cuisine and dish words", () => {
  it("reads nothing from text without letters", () => {
    expect(parseCuisine("")).toBeUndefined();
    expect(parseCuisine(" -- ")).toBeUndefined();
  });

  it("knows its own cuisines by name", () => {
    for (const cuisine of CUISINES) expect(parseCuisine(cuisine)).toBe(cuisine);
  });

  it("gives a dish without special tags the words of its name and its cuisine", () => {
    const words = dishWords("Zzqxv Surprise", CUISINES[0]);
    expect(words.has("zzqxv")).toBe(true);
    expect(words.has("surprise")).toBe(true);
    expect(dishWords("Zzqxv Surprise", CUISINES[0])).toBe(words);
  });
});

describe("singular form", () => {
  it("brings a plural ending in -ies and its singular to one stem", () => {
    expect(singular("berries")).toBe(singular("berry"));
    expect(singular("berries")).not.toBe("berries");
  });
});

describe("eval runner key", () => {
  it("is not required in development", () => {
    vi.stubEnv("EVAL_RUNNER_KEY", "");
    vi.stubEnv("NODE_ENV", "development");
    resetConfig();
    expect(evalRunnerAllowed(new Request("http://twiggy.test/"))).toBe(true);
  });

  it("must be set in production before any test user may spend credits", () => {
    vi.stubEnv("EVAL_RUNNER_KEY", "");
    resetConfig();
    vi.stubEnv("NODE_ENV", "production");
    expect(evalRunnerAllowed(new Request("http://twiggy.test/", { headers: { "x-eval-key": "anything" } }))).toBe(false);
  });
});

describe("public origin", () => {
  it("throws when the request names no host and no fallback url is given", () => {
    vi.stubEnv("PUBLIC_URL", "");
    resetConfig();
    expect(() => originFromHeaders(new Headers())).toThrow();
  });
});
