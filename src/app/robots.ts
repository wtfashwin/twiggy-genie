import type { MetadataRoute } from "next";
import { headers } from "next/headers";

import { originFromHeaders, PRIVATE_PATHS, PUBLIC_PATHS } from "@/server/public-site";

/** Every crawler, AI crawlers included, may read the public pages; the API and signed-in pages stay closed. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = originFromHeaders(await headers());
  return {
    rules: { userAgent: "*", allow: [...PUBLIC_PATHS], disallow: [...PRIVATE_PATHS] },
    sitemap: `${origin}/sitemap.xml`,
  };
}
