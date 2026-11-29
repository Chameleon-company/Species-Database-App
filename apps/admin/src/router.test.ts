import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router } from "./router";

const open = async (path: string, signedIn = true) => {
  if (signedIn) localStorage.setItem("admin_token", "token");
  const opened = createRouter({
    ...router.options,
    isServer: false,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await opened.load();
  const failed = opened.state.matches.some(({ status }) => status === "error");
  return failed ? "error page" : opened.history.location.href;
};

beforeEach(() => {
  vi.stubGlobal("window", { origin: "http://localhost", location: { origin: "http://localhost" } });
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
});

describe("old hash links", () => {
  it.each([
    ["/#/species/5", "/species/5"],
    ["/#/users", "/users"],
    ["/?utm=1#/media", "/media"],
  ])("%s opens %s", async (link, path) => {
    expect(await open(link)).toBe(path);
  });

  it.each(["/#//evil.example/x", "/#/\\evil.example"])("%s stays on this site", async (link) => {
    expect(await open(link)).toMatch(/^\/#/);
  });
});

describe("sign-in", () => {
  it.each(["/", "/species/5", "/#/species"])("%s needs a session", async (path) => {
    expect(await open(path, false)).toBe("/admin-login");
  });

  it("opens the home page when a session exists", async () => {
    expect(await open("/admin-login")).toBe("/");
  });
});

describe("search", () => {
  it.each(["/species?q=1.50", "/species?q=12345678901234567890", "/species?q=null"])("%s keeps its text", async (path) => {
    expect(await open(path)).toBe(path);
  });
});
