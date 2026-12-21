import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { strFromU8, unzipSync } from "fflate";
import * as z from "zod";

import { DATASET_SHA256, DATASET_URL } from "@/core/constants";
import {
  DatasetDishSchema,
  DatasetIntentSchema,
  DatasetRestaurantSchema,
  type DatasetDish,
  type DatasetIntent,
  type DatasetRestaurant,
} from "@/core/dataset";

export interface Dataset {
  restaurants: DatasetRestaurant[];
  dishes: DatasetDish[];
  intents: DatasetIntent[];
}

const CACHE_FILE = path.join(process.cwd(), ".data", "dataset", "twiggy_genie_v1.zip");

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readCached(): Promise<Uint8Array | undefined> {
  try {
    const bytes = new Uint8Array(await readFile(CACHE_FILE));
    return sha256(bytes) === DATASET_SHA256 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** Downloads the organiser's zip once, verifies its sha256, and caches it under .data/ (gitignored). */
export async function fetchDatasetZip(): Promise<Uint8Array> {
  const cached = await readCached();
  if (cached) return cached;
  const response = await fetch(DATASET_URL);
  if (!response.ok) throw new Error(`Dataset download failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = sha256(bytes);
  if (digest !== DATASET_SHA256) {
    throw new Error(`Dataset sha256 mismatch: expected ${DATASET_SHA256}, got ${digest}`);
  }
  await mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, bytes);
  return bytes;
}

function parseEntry<T>(files: Record<string, Uint8Array>, name: string, schema: z.ZodType<T>): T[] {
  const entry = files[`twiggy_genie_v1/${name}`];
  if (!entry) throw new Error(`Dataset zip is missing ${name}`);
  return z.array(schema).parse(JSON.parse(strFromU8(entry)));
}

export async function loadDataset(): Promise<Dataset> {
  const files = unzipSync(await fetchDatasetZip());
  const restaurants = parseEntry(files, "restaurants.json", DatasetRestaurantSchema);
  const dishes = parseEntry(files, "dishes.json", DatasetDishSchema);
  const intents = parseEntry(files, "intents.json", DatasetIntentSchema);
  const restaurantIds = new Set(restaurants.map((r) => r.id));
  const orphan = dishes.find((d) => !restaurantIds.has(d.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} references unknown restaurant ${orphan.restaurant_id}`);
  return { restaurants, dishes, intents };
}
