// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => {
  const router = { replace: () => undefined };
  return { useRouter: () => router, usePathname: () => "/connect" };
});
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import ConnectPage from "@/app/connect/page";
import { api } from "@/components/api";
import { FALLBACK_ERRORS } from "@/components/form-errors";

import { deferred, fakeApi, type Handler } from "./support/fake-api";
import { me } from "./support/fixtures";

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

const frames: Array<() => void> = [];
const cancelled: number[] = [];
let writeText: ReturnType<typeof vi.spyOn>;

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": () => me(), ...routes }) as never);
}
const runFrames = () => act(async () => void frames.splice(0).forEach((f) => f()));
const settle = () => act(async () => {});
const snippets = () => Array.from(document.querySelectorAll("pre")).map((p) => p.textContent ?? "");
const loaded = async (routes: Record<string, Handler>) => {
  serve(routes);
  const view = render(<ConnectPage />);
  await settle();
  return view;
};
const tokenItems = () => screen.queryAllByRole("listitem");
const copyStatuses = () => screen.getAllByRole("status").map((s) => s.textContent ?? "").filter(Boolean);
const copyButtons = () => screen.getAllByRole("button", { name: /^Copy / }) as HTMLButtonElement[];
const noTokens = { "GET /api/tokens": () => ({ tokens: [] }) };
const createButton = () => screen.getByRole("button", { name: "Create token" });
const user = () => userEvent.setup({ delay: null });

beforeEach(() => {
  vi.mocked(api).mockReset();
  frames.length = 0;
  cancelled.length = 0;
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => cancelled.push(id));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("connect page: token list", () => {
  it("says tokens are loading, then that there are none", async () => {
    serve({ "GET /api/tokens": () => new Promise(() => undefined) });
    const pending = render(<ConnectPage />);
    await settle();
    const pendingText = document.body.textContent;
    pending.unmount();
    await loaded(noTokens);
    expect(document.body.textContent).not.toBe(pendingText);
    expect(screen.queryAllByRole("list")).toHaveLength(0);
  });

  it("lists only tokens that are not revoked, with last use shown as a date or as unused", async () => {
    const used = row({ id: "a", label: "Used one", lastUsedAt: "2026-03-04T10:00:00Z" });
    const fresh = row({ id: "b", label: "Fresh one" });
    const gone = row({ id: "c", label: "Revoked one", revokedAt: "2026-02-01T00:00:00Z" });
    await loaded({ "GET /api/tokens": () => ({ tokens: [used, fresh, gone] }) });
    const items = tokenItems();
    const date = new Date(used.lastUsedAt!).toLocaleDateString("en-IN");
    expect(items).toHaveLength(2);
    expect(document.body.textContent).not.toContain(gone.label);
    expect(items[0]!.textContent).toContain(date);
    expect(items[0]!.textContent).toContain(used.prefix);
    expect(items[1]!.textContent).not.toContain(date);
  });

  it("explains how soon a revoke takes effect, but only when tokens exist and the server said", async () => {
    const seconds = 37;
    const withTokens = await loaded({ "GET /api/tokens": () => ({ tokens: [row()], revoke_takes_effect_within_seconds: seconds }) });
    expect(document.body.textContent).toContain(String(seconds));
    withTokens.unmount();
    const empty = await loaded({ "GET /api/tokens": () => ({ tokens: [], revoke_takes_effect_within_seconds: seconds }) });
    expect(document.body.textContent).not.toContain(String(seconds));
    empty.unmount();
    await loaded({ "GET /api/tokens": () => ({ tokens: [row()] }) });
    expect(document.body.textContent).not.toContain(String(seconds));
  });

  it("when the list cannot load, shows an alert and a retry that loads it", async () => {
    let calls = 0;
    await loaded({
      "GET /api/tokens": () => {
        if (calls++ === 0) throw new Error("offline");
        return { tokens: [row({ label: "Back again" })] };
      },
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent!.length).toBeGreaterThan(0);
    await user().click(within(alert).getByRole("button"));
    await screen.findByText("Back again");
    expect(calls).toBe(2);
    await waitFor(() => expect(screen.queryAllByRole("alert")).toHaveLength(0));
  });

  it("a list that arrives after leaving the page is ignored", async () => {
    const late = deferred<{ tokens: Row[] }>();
    serve({ "GET /api/tokens": () => late.promise });
    const view = render(<ConnectPage />);
    await settle();
    view.unmount();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => late.resolve({ tokens: [row()] }));
    expect(error).not.toHaveBeenCalled();
    expect(document.body.textContent).toBe("");
    error.mockRestore();
  });

  it("a failure that arrives after leaving the page is ignored", async () => {
    const late = deferred<{ tokens: Row[] }>();
    serve({ "GET /api/tokens": () => late.promise });
    const view = render(<ConnectPage />);
    await settle();
    view.unmount();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => late.reject(new Error("late")));
    expect(error).not.toHaveBeenCalled();
    expect(document.body.textContent).toBe("");
    error.mockRestore();
  });
});

describe("connect page: snippets and address", () => {
  it("shows a placeholder host until the page knows its own address", async () => {
    await loaded(noTokens);
    const origin = window.location.origin;
    expect(snippets().every((s) => !s.includes(`${origin}/mcp`))).toBe(true);
    await runFrames();
    expect(snippets().every((s) => s.includes(`${origin}/mcp`))).toBe(true);
    expect(document.body.textContent).toContain(`${origin}/mcp`);
  });

  it("stops waiting for the address when the page goes away", async () => {
    const view = await loaded(noTokens);
    view.unmount();
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toBe(frames.length);
  });

  it("every snippet carries the same placeholder token until one is made", async () => {
    await loaded(noTokens);
    const [first, ...rest] = snippets().map((s) => s.match(/twg_[A-Z_]+/)?.[0]);
    expect(first).toMatch(/^twg_[A-Z_]+$/);
    expect(rest.every((t) => t === first)).toBe(true);
  });
});

describe("connect page: creating and revoking", () => {
  it("creating a token sends the label, shows the token once and puts it in every snippet", async () => {
    const created = "twg_realtoken123";
    const label = "My laptop";
    const tokens: Row[] = [];
    await loaded({
      "GET /api/tokens": () => ({ tokens }),
      "POST /api/tokens": () => (tokens.push(row({ id: "n1", label })), { token: created }),
    });
    const u = user();
    const box = screen.getByLabelText(/label/i);
    await u.clear(box);
    await u.type(box, label);
    await u.click(createButton());
    const post = vi.mocked(api).mock.calls.find(([p, c]) => p === "/api/tokens" && c?.method === "POST")!;
    expect(post[1]).toMatchObject({ body: { label } });
    await waitFor(() => expect(Array.from(document.querySelectorAll("code")).some((c) => c.textContent === created)).toBe(true));
    expect(snippets().every((s) => s.includes(created))).toBe(true);
    expect((await screen.findByRole("listitem")).textContent).toContain(label);
  });

  it("a failed create shows the reason; a thrown non-error shows a general message", async () => {
    let fail: unknown = new Error("Too many tokens");
    await loaded({
      ...noTokens,
      "POST /api/tokens": () => {
        throw fail;
      },
    });
    const u = user();
    await u.click(createButton());
    expect((await screen.findByRole("alert")).textContent).toBe("Too many tokens");
    fail = "boom";
    await u.click(createButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).not.toBe("Too many tokens"));
    const text = screen.getByRole("alert").textContent!;
    expect(text).toBe(FALLBACK_ERRORS.createToken);
    expect(text).not.toContain("boom");
  });

  it("revoking deletes that token and reloads the list", async () => {
    const tokens = [row({ id: "keep", label: "Keep" }), row({ id: "drop", label: "Drop" })];
    await loaded({
      "GET /api/tokens": () => ({ tokens: [...tokens] }),
      "DELETE /api/tokens/drop": () => void tokens.pop(),
    });
    const drop = tokenItems()[1]!;
    await user().click(within(drop).getByRole("button"));
    await waitFor(() => expect(tokenItems()).toHaveLength(1));
    expect(vi.mocked(api).mock.calls.some(([p, c]) => p === "/api/tokens/drop" && c?.method === "DELETE")).toBe(true);
    expect(document.body.textContent).toContain("Drop");
    expect(screen.getByRole("listitem").textContent).not.toContain("Drop");
  });

  it("a failed revoke shows the reason; a thrown non-error shows a general message", async () => {
    let fail: unknown = new Error("Not allowed");
    await loaded({
      "GET /api/tokens": () => ({ tokens: [row({ id: "x" })] }),
      "DELETE /api/tokens/x": () => {
        throw fail;
      },
    });
    const revoke = () => within(screen.getByRole("listitem")).getByRole("button");
    const u = user();
    await u.click(revoke());
    expect((await screen.findByRole("alert")).textContent).toBe("Not allowed");
    fail = 7;
    await u.click(revoke());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(FALLBACK_ERRORS.revokeToken));
  });
});

describe("connect page: copy buttons", () => {
  const stubClipboard = (u: ReturnType<typeof user>) => {
    writeText = vi.spyOn(navigator.clipboard, "writeText");
    return u;
  };

  it("copies a snippet, says so, and goes quiet after a few seconds", async () => {
    const u = user();
    await loaded(noTokens);
    stubClipboard(u);
    writeText.mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    expect(copyStatuses()).toHaveLength(0);
    await act(async () => void fireEvent.click(copyButtons()[0]!));
    expect(writeText).toHaveBeenCalledWith(snippets()[0]);
    expect(copyStatuses()).toHaveLength(1); // the click ran inside act, which flushed the clipboard promise
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(copyStatuses()).toHaveLength(0);
  });

  it("says differently when copying worked and when it was refused", async () => {
    const u = user();
    await loaded(noTokens);
    stubClipboard(u);
    writeText.mockRejectedValueOnce(new Error("denied"));
    await u.click(copyButtons()[0]!);
    writeText.mockResolvedValue(undefined);
    await u.click(copyButtons()[1]!);
    await waitFor(() => expect(new Set(copyStatuses()).size).toBe(2));
  });

  it("a fresh token can be copied on its own", async () => {
    const u = user();
    const created = "twg_abc";
    await loaded({ ...noTokens, "POST /api/tokens": () => ({ token: created }) });
    stubClipboard(u);
    writeText.mockResolvedValue(undefined);
    await u.click(createButton());
    await u.click(await screen.findByRole("button", { name: /copy token/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(created));
  });
});
