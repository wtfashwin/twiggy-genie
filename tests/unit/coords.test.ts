import { describe, expect, it } from "vitest";

import { parseCoords, roundCoord } from "@/core/coords";

describe("parseCoords", () => {
  it.each([
    ["12.9716, 77.5946", { lat: 12.9716, lng: 77.5946 }],
    ["12.9716,77.5946", { lat: 12.9716, lng: 77.5946 }],
    ["12.9716 77.5946", { lat: 12.9716, lng: 77.5946 }],
    ["  12.9716 ,   77.5946  ", { lat: 12.9716, lng: 77.5946 }],
    ["-33.87, 151.21", { lat: -33.87, lng: 151.21 }],
    ["90, 180", { lat: 90, lng: 180 }],
    ["0 0", { lat: 0, lng: 0 }],
  ])("reads %j", (text, expected) => {
    expect(parseCoords(text)).toEqual(expected);
  });

  it.each([
    "",
    "   ",
    "12.9716",
    "12.9716, 77.5946, 5",
    "91, 77",
    "12, 181",
    "-91, 0",
    "NaN, 1",
    "Infinity, 1",
    "abc, def",
    "12.9716; 77.5946",
    "1e3, 5",
  ])("rejects %j", (text) => {
    expect(parseCoords(text)).toBeUndefined();
  });

  it("rounds to five decimals, about one metre", () => {
    expect(roundCoord(12.971599999)).toBe(12.9716);
    expect(roundCoord(77.594612349)).toBe(77.59461);
  });
});
