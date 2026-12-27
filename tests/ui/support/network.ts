/** Fake fetch and fake server-sent streams for UI tests. Nothing here touches a real network. */
import { vi } from "vitest";

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export type Handler = (request: { url: string; method: string; body: unknown; signal?: AbortSignal | null }) => Response | Promise<Response>;

export interface FakeServer {
  /** Replace the handler for one route, "METHOD /path". */
  route: (key: string, handler: Handler) => void;
  calls: { key: string; body: unknown }[];
  callsTo: (key: string) => unknown[];
}

/** Installs a fetch that answers by "METHOD /path"; a route nobody registered is a test mistake and throws. */
export function installServer(routes: Record<string, Handler> = {}): FakeServer {
  const table = new Map(Object.entries(routes));
  const calls: FakeServer["calls"] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://app.test");
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const key = `${method} ${url.pathname}`;
      const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
      const body = typeof raw === "string" && raw ? (JSON.parse(raw) as unknown) : undefined;
      calls.push({ key, body });
      const handler = table.get(key);
      if (!handler) throw new Error(`No fake route for ${key}`);
      return handler({ url: url.pathname, method, body, signal: init?.signal });
    }),
  );
  return {
    route: (key, handler) => void table.set(key, handler),
    calls,
    callsTo: (key) => calls.filter((c) => c.key === key).map((c) => c.body),
  };
}

export interface LiveStream {
  response: Response;
  send: (chunk: object) => void;
  end: () => void;
  fail: (error: unknown) => void;
}

/** A model stream the test feeds by hand: the reply stays "streaming" until end() is called. */
export function liveStream(): LiveStream {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  return {
    response: new Response(body, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }),
    send: (chunk) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)),
    end: () => {
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
    fail: (error) => controller.error(error),
  };
}

/** A whole model reply at once. */
export function reply(chunks: object[]): Response {
  const encoder = new TextEncoder();
  const text = [...chunks, "[DONE]"].map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("");
  return new Response(encoder.encode(text), { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
}

export const textReply = (text: string, id = "t1"): object[] => [{ type: "start" }, { type: "text-start", id }, { type: "text-delta", id, delta: text }, { type: "text-end", id }, { type: "finish" }];

export const toolReply = (toolCallId: string, toolName: string, input: object, output: object): object[] => [
  { type: "start" },
  { type: "tool-input-available", toolCallId, toolName, input },
  { type: "tool-output-available", toolCallId, output },
  { type: "finish" },
];

/** A minimal EventSource whose events the test fires itself. */
export class FakeEventSource {
  static all: FakeEventSource[] = [];
  static CLOSED = 2;
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 1;
  closed = false;
  private handlers = new Map<string, ((e: Event) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(type: string, event: Event) {
    for (const fn of this.handlers.get(type) ?? []) fn(event);
  }
}

/** Makes requests the test picks fail with the given reason, while all other requests go to the fake server. */
export function failFetchWhen(match: (url: string, init?: RequestInit) => boolean, reason: unknown) {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => (match(String(input), init) ? Promise.reject(reason) : real(input, init)));
}
