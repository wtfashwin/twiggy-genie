import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DATASET_SHA256, DATASET_URL } from "@/core/constants";

let realZip: Uint8Array;
let workDir: string;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const cacheFile = () => path.join(workDir, ".data", "dataset", "twiggy_genie_v1.zip");

beforeAll(async () => {
  const real = await import("@/server/dataset");
  realZip = await real.fetchDatasetZip();
});

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), "dataset-"));
  vi.resetModules();
  vi.spyOn(process, "cwd").mockReturnValue(workDir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock("@/core/constants");
  vi.resetModules();
  await rm(workDir, { recursive: true, force: true });
});

const freshModule = () => import("@/server/dataset");

function download(bytes: Uint8Array, status = 200) {
  const fetchMock = vi.fn(async () => new Response(status === 200 ? new Blob([bytes as BlobPart]) : null, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function seedCache(bytes: Uint8Array) {
  await mkdir(path.dirname(cacheFile()), { recursive: true });
  await writeFile(cacheFile(), bytes);
}

describe("dataset zip download and cache", () => {
  it("uses a cached zip whose checksum matches, without any download", async () => {
    await seedCache(realZip);
    const fetchMock = download(new Uint8Array());
    const { fetchDatasetZip } = await freshModule();
    expect(sha256(await fetchDatasetZip())).toBe(DATASET_SHA256);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads once from the published address, verifies it, and caches it for the next call", async () => {
    const fetchMock = download(realZip);
    const { fetchDatasetZip } = await freshModule();
    expect(sha256(await fetchDatasetZip())).toBe(DATASET_SHA256);
    expect(fetchMock).toHaveBeenCalledWith(DATASET_URL);
    expect(sha256(new Uint8Array(await readFile(cacheFile())))).toBe(DATASET_SHA256);
    await fetchDatasetZip();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws with the HTTP status when the download fails, and caches nothing", async () => {
    const failing = 503;
    download(realZip, failing);
    const { fetchDatasetZip } = await freshModule();
    await expect(fetchDatasetZip()).rejects.toThrow(String(failing));
    await expect(readFile(cacheFile())).rejects.toThrow();
  });

  it("refuses a download whose checksum is wrong, and does not cache it", async () => {
    const tampered = new Uint8Array(realZip);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    download(tampered);
    const { fetchDatasetZip } = await freshModule();
    await expect(fetchDatasetZip()).rejects.toThrow(sha256(tampered));
    await expect(readFile(cacheFile())).rejects.toThrow();
  });

  it("replaces a corrupted cache file with a fresh download", async () => {
    await seedCache(strToU8("not a zip"));
    const fetchMock = download(realZip);
    const { fetchDatasetZip } = await freshModule();
    expect(sha256(await fetchDatasetZip())).toBe(DATASET_SHA256);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sha256(new Uint8Array(await readFile(cacheFile())))).toBe(DATASET_SHA256);
  });
});

describe("loading the dataset from a zip", () => {
  /** Serves `files` as the dataset: the expected checksum is swapped for theirs so the zip is accepted. */
  async function loadFrom(change: (files: Record<string, Uint8Array>, folder: string) => void) {
    const files = unzipSync(realZip);
    const folder = Object.keys(files)[0]!.split("/")[0]!;
    change(files, folder);
    const zip = zipSync(files);
    vi.doMock("@/core/constants", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/core/constants")>()), DATASET_SHA256: sha256(zip) }));
    await seedCache(zip);
    return (await freshModule()).loadDataset();
  }

  it("loads restaurants, dishes and intents from the real zip", async () => {
    const ds = await loadFrom(() => undefined);
    expect(ds.restaurants.length).toBeGreaterThan(0);
    expect(ds.dishes.length).toBeGreaterThan(0);
    expect(ds.intents.length).toBeGreaterThan(0);
    const ids = new Set(ds.restaurants.map((r) => r.id));
    expect(ds.dishes.every((d) => ids.has(d.restaurant_id))).toBe(true);
  });

  it("names the file that is missing from the zip", async () => {
    await expect(loadFrom((files, folder) => delete files[`${folder}/intents.json`])).rejects.toThrow("intents.json");
  });

  it("refuses a dish that belongs to no restaurant, naming both", async () => {
    let removed = "";
    await expect(
      loadFrom((files, folder) => {
        const key = `${folder}/restaurants.json`;
        const restaurants = JSON.parse(strFromU8(files[key]!)) as Array<{ id: string }>;
        removed = restaurants.shift()!.id;
        files[key] = strToU8(JSON.stringify(restaurants));
      }),
    ).rejects.toThrow(new RegExp(`Dish .* references unknown restaurant ${removed}`));
  });
});
