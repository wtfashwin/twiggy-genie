export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly status: number,
    /** The rest of the error body, such as `nearest_city` on a 422. */
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }
}

/** JSON fetch against our own API (same origin, so the session cookie goes along). */
export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    signal: init.signal,
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  // An error reply may have no JSON body, so it falls back to {}. A success reply always has one:
  // if it cannot be read (the request was cancelled mid-body, the connection dropped), that is a
  // failure, never an empty object that callers would take for a real cart or profile.
  if (res.status === 204) return undefined as T; // no body by design
  const body = (await res.json().catch((error: unknown) => {
    if (res.ok) throw error;
    return {};
  })) as { error?: { message?: string; code?: string; hint?: string } & Record<string, unknown> };
  if (!res.ok) throw new ApiError(body.error?.message ?? `Request failed (${res.status})`, body.error?.code, res.status, body.error);
  return body as T;
}
