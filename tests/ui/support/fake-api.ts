import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { ApiError } from "@/components/api";

type Call = { method?: string; body?: unknown; signal?: AbortSignal };
export type Handler = (call: Call, path: string) => unknown;

/** True when the app has an API route file for this path, treating [param] folders as wildcards. */
function apiRouteExists(path: string): boolean {
  let dir = join(process.cwd(), "src/app");
  for (const segment of path.split("?")[0]!.split("/").filter(Boolean)) {
    if (existsSync(join(dir, segment))) dir = join(dir, segment);
    else {
      const dynamic = existsSync(dir) ? readdirSync(dir).find((d) => /^\[.+\]$/.test(d)) : undefined;
      if (!dynamic) return false;
      dir = join(dir, dynamic);
    }
  }
  return existsSync(join(dir, "route.ts"));
}

/**
 * A fake server for `api()`: routes are keyed "METHOD /path". A request to a path the app does not
 * serve, or one nobody set up, fails the test loudly.
 */
export function fakeApi(routes: Record<string, Handler>) {
  return async (path: string, call: Call = {}) => {
    if (!apiRouteExists(path)) throw new Error(`the app has no API route for ${path}`);
    const key = `${call.method ?? "GET"} ${path}`;
    const handler = routes[key];
    if (!handler) throw new Error(`nobody set up ${key}`);
    return handler(call, path);
  };
}

export const apiError = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => new ApiError(message, code, status, details);

export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
