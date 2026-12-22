import { beforeAll, describe, expect, it } from "vitest";

import { CITIES } from "@/core/constants";
import { loadDataset } from "@/server/dataset";

describe("CITIES", () => {
  let datasetCities: string[] = [];
  beforeAll(async () => {
    datasetCities = [...new Set((await loadDataset()).restaurants.map((r) => r.city))].sort();
  });

  it("is exactly the dataset's distinct cities, so no hand-kept list can drift from the data", () => {
    expect([...CITIES].sort()).toEqual(datasetCities);
  });
});
