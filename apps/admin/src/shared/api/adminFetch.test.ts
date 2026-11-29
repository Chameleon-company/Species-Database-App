import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminFetch, SessionEndedError } from "./adminFetch";
import { onSessionEnd, saveAdminToken } from "./adminSession";

const assign = vi.fn<(url: string) => void>();

const openAt = (pathname: string) => {
  vi.stubGlobal("window", { location: { pathname, assign } });
};

beforeEach(() => {
  assign.mockClear();
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 401 })));
  saveAdminToken("token");
});

describe("a 401", () => {
  it("opens the sign-in page when nothing listens", async () => {
    openAt("/users");
    await expect(adminFetch("/x")).rejects.toThrow(SessionEndedError);
    expect(assign.mock.calls).toEqual([["/admin-login"]]);
  });

  it.each(["/admin-login", "/admin-login/"])("does not reload the sign-in page at %s", async (path) => {
    openAt(path);
    await expect(adminFetch("/x")).rejects.toThrow(SessionEndedError);
    expect(assign).not.toHaveBeenCalled();
  });

  it("leaves the navigation to a listener", async () => {
    openAt("/users");
    const stop = onSessionEnd(() => undefined);
    await expect(adminFetch("/x")).rejects.toThrow(SessionEndedError);
    stop();
    expect(assign).not.toHaveBeenCalled();
  });
});
