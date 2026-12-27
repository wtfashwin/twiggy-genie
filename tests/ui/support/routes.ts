import { existsSync } from "node:fs";
import { join } from "node:path";

/** True when the app has a page for this path, so a link target is checked against the real route tree. */
export function routeExists(href: string): boolean {
  const path = href.split(/[?#]/)[0]!;
  const dir = join(process.cwd(), "src/app", path);
  return existsSync(join(dir, "page.tsx"));
}
