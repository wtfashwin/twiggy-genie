import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, code: "" };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, useParams: () => ({ code: nav.code }) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import GroupPage, { metadata } from "@/app/group/[code]/page";
import { JoinGroup } from "@/app/group/[code]/join";
import { api } from "@/components/api";
import { joinProblem } from "@/components/group-join";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { group, me } from "./support/fixtures";
import { by, mount } from "./support/mini-dom";
import { routeExists } from "./support/routes";

const code = "SECRET-CODE";
function serve(account: Handler, join: Handler = () => ({ group: group() })) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": account, "POST /api/groups/join": join }) as never);
}
beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  nav.code = code;
  vi.stubGlobal("window", { location: { pathname: `/group/${code}`, search: "", hash: "" } });
});

describe("group page", () => {
  it("keeps the secret link out of search results and referrers", () => {
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });

  it("renders the join screen", async () => {
    serve(() => me());
    const app = mount(<GroupPage />);
    await app.settle();
    expect(app.query(by.role("button"))).toBeDefined();
  });
});

describe("joining a group order", () => {
  it("a signed-out visitor is asked to log in or sign up and returns to this link afterwards", async () => {
    serve(() => {
      throw apiError(401, "UNAUTHENTICATED", "Sign in");
    });
    const app = mount(<JoinGroup />);
    await app.settle();
    const links = app.all(by.type("a"));
    const login = links.find((l) => String(l.props.href).startsWith("/login"))!;
    const signup = links.find((l) => String(l.props.href).startsWith("/signup"))!;
    for (const l of [login, signup]) {
      expect(l.props.href).toContain(encodeURIComponent(`/group/${code}`));
      expect(routeExists(l.props.href)).toBe(true);
    }
    expect(app.query(by.type("button"))).toBeUndefined();
  });

  it("offers a retry when the account cannot be loaded", async () => {
    let calls = 0;
    serve(() => {
      if (calls++ === 0) throw new Error("offline");
      return me();
    });
    const app = mount(<JoinGroup />);
    await app.settle();
    expect(app.text(app.get(by.role("alert"))).length).toBeGreaterThan(0);
    await app.fire(app.get(by.type("button")), "onClick");
    expect(app.all(by.role("alert")).map((a) => app.text(a)).join("")).toBe("");
    expect(app.get(by.type("button")).props.disabled).toBe(false);
  });

  it("the join button waits until the account is known", () => {
    serve(() => new Promise(() => undefined));
    const app = mount(<JoinGroup />);
    expect(app.get(by.type("button")).props.disabled).toBe(true);
  });

  it("joining sends the code, says who you joined, and moves to the chat", async () => {
    const joined = group();
    serve(() => me(), () => ({ group: joined }));
    const app = mount(<JoinGroup />);
    await app.settle();
    await app.fire(app.get(by.type("button")), "onClick");
    const call = vi.mocked(api).mock.calls.find(([p]) => p === "/api/groups/join")!;
    expect(call[1]).toMatchObject({ method: "POST", body: { code } });
    const host = joined.members.find((m) => m.role === "host")!.name;
    const status = app.text(app.get(by.role("status")));
    expect(status).toContain(host);
    expect(status).toContain(String(joined.members.length));
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
    expect(app.get(by.type("button")).props.disabled).toBe(true);
  });

  it("while joining the button is busy", async () => {
    const wait = deferred<{ group: ReturnType<typeof group> }>();
    serve(() => me(), () => wait.promise);
    const app = mount(<JoinGroup />);
    await app.settle();
    const pending = app.fire(app.get(by.type("button")), "onClick");
    await app.settle();
    expect(app.get(by.type("button")).props["aria-busy"]).toBe(true);
    expect(app.get(by.type("button")).props.disabled).toBe(true);
    wait.resolve({ group: group() });
    await pending;
  });

  it("a refused join shows the reason in an alert that takes focus, and the button works again", async () => {
    const failure = apiError(409, "GROUP_FULL", "ignored");
    serve(() => me(), () => {
      throw failure;
    });
    const app = mount(<JoinGroup />);
    await app.settle();
    await app.fire(app.get(by.type("button")), "onClick");
    const alert = app.get(by.role("alert"));
    expect(app.text(alert)).toBe(joinProblem(failure));
    expect(app.isFocused(alert)).toBe(true);
    expect(app.get(by.type("button")).props.disabled).toBe(false);
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
