import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
vi.mock("next/navigation", () => {
  const router = { replace: () => undefined };
  return { useRouter: () => router, usePathname: () => "/connect" };
});
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import ConnectPage from "@/app/connect/page";
import { api } from "@/components/api";

import { deferred, fakeApi, type Handler } from "./support/fake-api";
import { me } from "./support/fixtures";
import { by, field, mount, submitEvent, typed, type App } from "./support/mini-dom";

interface Row {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}
const row = (patch: Partial<Row> = {}): Row => ({ id: "t1", label: "Laptop", prefix: "twg_ab12", createdAt: "2026-01-01T00:00:00Z", lastUsedAt: null, expiresAt: null, revokedAt: null, ...patch });

const origin = "https://twiggy.example";
const frames: Array<() => void> = [];
const cancelled: number[] = [];
const writeText = vi.fn();

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": () => me(), ...routes }) as never);
}
const runFrames = () => frames.splice(0).forEach((f) => f());
const snippets = (app: App) => app.all(by.type("pre")).map((p) => app.text(p));
const loaded = async (routes: Record<string, Handler>) => {
  serve(routes);
  const app = mount(<ConnectPage />);
  await app.settle();
  return app;
};
const copyStatuses = (app: App) => app.all((n) => n.type === "span" && n.props.role === "status").map((s) => app.text(s));
const noTokens = { "GET /api/tokens": () => ({ tokens: [] }) };

beforeEach(() => {
  vi.mocked(api).mockReset();
  frames.length = 0;
  cancelled.length = 0;
  writeText.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => cancelled.push(id));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("window", { location: { origin, pathname: "/connect", search: "", hash: "" } });
});
afterEach(() => vi.useRealTimers());

describe("connect page: token list", () => {
  it("says tokens are loading, then that there are none", async () => {
    serve({ "GET /api/tokens": () => new Promise(() => undefined) });
    const pending = mount(<ConnectPage />);
    await pending.settle();
    const done = await loaded(noTokens);
    expect(done.text()).not.toBe(pending.text());
    expect(done.all(by.type("ul"))).toHaveLength(0);
  });

  it("lists only tokens that are not revoked, with last use shown as a date or as unused", async () => {
    const used = row({ id: "a", label: "Used one", lastUsedAt: "2026-03-04T10:00:00Z" });
    const fresh = row({ id: "b", label: "Fresh one" });
    const gone = row({ id: "c", label: "Revoked one", revokedAt: "2026-02-01T00:00:00Z" });
    const app = await loaded({ "GET /api/tokens": () => ({ tokens: [used, fresh, gone] }) });
    const items = app.all(by.type("li"));
    const date = new Date(used.lastUsedAt!).toLocaleDateString("en-IN");
    expect(items).toHaveLength(2);
    expect(app.text()).not.toContain(gone.label);
    expect(app.text(items[0]!)).toContain(date);
    expect(app.text(items[0]!)).toContain(used.prefix);
    expect(app.text(items[1]!)).not.toContain(date);
  });

  it("explains how soon a revoke takes effect, but only when tokens exist and the server said", async () => {
    const seconds = 37;
    const withTokens = await loaded({ "GET /api/tokens": () => ({ tokens: [row()], revoke_takes_effect_within_seconds: seconds }) });
    expect(withTokens.text()).toContain(String(seconds));
    const empty = await loaded({ "GET /api/tokens": () => ({ tokens: [], revoke_takes_effect_within_seconds: seconds }) });
    expect(empty.text()).not.toContain(String(seconds));
    const unsaid = await loaded({ "GET /api/tokens": () => ({ tokens: [row()] }) });
    expect(unsaid.text()).not.toContain(String(seconds));
  });

  it("when the list cannot load, shows an alert and a retry that loads it", async () => {
    let calls = 0;
    const app = await loaded({
      "GET /api/tokens": () => {
        if (calls++ === 0) throw new Error("offline");
        return { tokens: [row({ label: "Back again" })] };
      },
    });
    expect(app.text(app.all(by.role("alert"))[0]!).length).toBeGreaterThan(0);
    const alert = app.all(by.role("alert"))[0]!;
    await app.fire(app.within(alert, by.type("button"))[0]!, "onClick");
    expect(calls).toBe(2);
    expect(app.text()).toContain("Back again");
    expect(app.all(by.role("alert"))).toHaveLength(0);
  });

  it("a list that arrives after leaving the page is ignored", async () => {
    const late = deferred<{ tokens: Row[] }>();
    serve({ "GET /api/tokens": () => late.promise });
    const app = mount(<ConnectPage />);
    await app.settle();
    app.unmount();
    const before = app.renders;
    late.resolve({ tokens: [row()] });
    await app.settle();
    expect(app.renders).toBe(before);
  });

  it("a failure that arrives after leaving the page is ignored", async () => {
    const late = deferred<{ tokens: Row[] }>();
    serve({ "GET /api/tokens": () => late.promise });
    const app = mount(<ConnectPage />);
    await app.settle();
    app.unmount();
    const before = app.renders;
    late.reject(new Error("late"));
    await app.settle();
    expect(app.renders).toBe(before);
  });
});

describe("connect page: snippets and address", () => {
  it("shows a placeholder host until the page knows its own address", async () => {
    const app = await loaded(noTokens);
    expect(snippets(app).every((s) => !s.includes(origin))).toBe(true);
    runFrames();
    await app.settle();
    expect(snippets(app).every((s) => s.includes(`${origin}/mcp`))).toBe(true);
    expect(app.text()).toContain(`${origin}/mcp`);
  });

  it("stops waiting for the address when the page goes away", async () => {
    const app = await loaded(noTokens);
    app.unmount();
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toBe(frames.length);
  });

  it("every snippet carries the same placeholder token until one is made", async () => {
    const app = await loaded(noTokens);
    const [first, ...rest] = snippets(app).map((s) => s.match(/twg_[A-Z_]+/)?.[0]);
    expect(first).toBeDefined();
    expect(rest.every((t) => t === first)).toBe(true);
  });
});

describe("connect page: creating and revoking", () => {
  it("creating a token sends the label, shows the token once and puts it in every snippet", async () => {
    const created = "twg_realtoken123";
    const label = "My laptop";
    const tokens: Row[] = [];
    const app = await loaded({
      "GET /api/tokens": () => ({ tokens }),
      "POST /api/tokens": () => (tokens.push(row({ id: "n1", label })), { token: created }),
    });
    await app.fire(field(app, /label/i), "onChange", typed(label));
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    const post = vi.mocked(api).mock.calls.find(([p, c]) => p === "/api/tokens" && c?.method === "POST")!;
    expect(post[1]).toMatchObject({ body: { label } });
    expect(app.all(by.type("code")).some((c) => app.text(c) === created)).toBe(true);
    expect(snippets(app).every((s) => s.includes(created))).toBe(true);
    expect(app.text(app.get(by.type("li")))).toContain(label);
  });

  it("a failed create shows the reason; a thrown non-error shows a general message", async () => {
    let fail: unknown = new Error("Too many tokens");
    const app = await loaded({
      ...noTokens,
      "POST /api/tokens": () => {
        throw fail;
      },
    });
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    expect(app.text(app.get(by.role("alert")))).toBe("Too many tokens");
    fail = "boom";
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    const text = app.text(app.get(by.role("alert")));
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("boom");
  });

  it("revoking deletes that token and reloads the list", async () => {
    const tokens = [row({ id: "keep", label: "Keep" }), row({ id: "drop", label: "Drop" })];
    const app = await loaded({
      "GET /api/tokens": () => ({ tokens: [...tokens] }),
      "DELETE /api/tokens/drop": () => void tokens.pop(),
    });
    const drop = app.all(by.type("li"))[1]!;
    await app.fire(app.within(drop, by.type("button"))[0]!, "onClick");
    expect(vi.mocked(api).mock.calls.some(([p, c]) => p === "/api/tokens/drop" && c?.method === "DELETE")).toBe(true);
    expect(app.all(by.type("li"))).toHaveLength(1);
    expect(app.text()).toContain("Drop");
    expect(app.text(app.get(by.type("li")))).not.toContain("Drop");
  });

  it("a failed revoke shows the reason; a thrown non-error shows a general message", async () => {
    let fail: unknown = new Error("Not allowed");
    const app = await loaded({
      "GET /api/tokens": () => ({ tokens: [row({ id: "x" })] }),
      "DELETE /api/tokens/x": () => {
        throw fail;
      },
    });
    const revoke = () => app.within(app.get(by.type("li")), by.type("button"))[0]!;
    await app.fire(revoke(), "onClick");
    expect(app.text(app.get(by.role("alert")))).toBe("Not allowed");
    fail = 7;
    await app.fire(revoke(), "onClick");
    expect(app.text(app.get(by.role("alert"))).length).toBeGreaterThan(0);
    expect(app.text(app.get(by.role("alert")))).not.toBe("Not allowed");
  });
});

describe("connect page: copy buttons", () => {
  it("copies a snippet, says so, and goes quiet after a few seconds", async () => {
    writeText.mockResolvedValue(undefined);
    const app = await loaded(noTokens);
    expect(copyStatuses(app).filter(Boolean)).toHaveLength(0);
    await app.fire(app.all(by.role("button", /^Copy /))[0]!, "onClick");
    expect(writeText).toHaveBeenCalledWith(snippets(app)[0]);
    expect(copyStatuses(app).filter(Boolean)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    await app.settle();
    expect(copyStatuses(app).filter(Boolean)).toHaveLength(0);
  });

  it("says differently when copying worked and when it was refused", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    const app = await loaded(noTokens);
    await app.fire(app.all(by.role("button", /^Copy /))[0]!, "onClick");
    writeText.mockResolvedValue(undefined);
    await app.fire(app.all(by.role("button", /^Copy /))[1]!, "onClick");
    expect(new Set(copyStatuses(app).filter(Boolean)).size).toBe(2);
  });

  it("a fresh token can be copied on its own", async () => {
    writeText.mockResolvedValue(undefined);
    const created = "twg_abc";
    const app = await loaded({ ...noTokens, "POST /api/tokens": () => ({ token: created }) });
    await app.fire(app.get(by.role("form")), "onSubmit", submitEvent());
    await app.fire(app.get(by.role("button", /copy token/i)), "onClick");
    expect(writeText).toHaveBeenCalledWith(created);
  });
});
