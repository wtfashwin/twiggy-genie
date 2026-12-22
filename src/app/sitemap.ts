import type { MetadataRoute } from "next";
import { headers } from "next/headers";

import { originFromHeaders, PUBLIC_PATHS } from "@/server/public-site";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = originFromHeaders(await headers());
  return PUBLIC_PATHS.map((path) => ({ url: `${origin}${path}` }));
}
