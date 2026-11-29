import { createMemoryHistory, createRouter, lazyRouteComponent } from "@tanstack/react-router";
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

  it.each(["/#/%09/evil.example", "/#/%0A/evil.example"])("%s opens the home page", async (link) => {
    expect(await open(link)).toBe("/");
  });
});

describe("unknown paths", () => {
  it.each(["/nope", "/species/5/x", "/#/removed"])("%s opens the home page", async (path) => {
    expect(await open(path)).toBe("/");
  });

  it("asks for a session first", async () => {
    expect(await open("/nope", false)).toBe("/admin-login");
  });
});

describe("a missing chunk", () => {
  it("every admin page loads as its own chunk", () => {
    const pages = Object.values(router.routesById).filter(({ id }) => id.startsWith("/_admin/"));
    expect(pages).toHaveLength(9);
    for (const { options } of pages) expect(options.component?.name).toBe("Lazy");
  });

  it("reloads the document once", async () => {
    const reload = vi.fn<() => void>();
    const stored = new Map<string, string>();
    vi.stubGlobal("window", { location: { reload } });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const missing = new TypeError("Failed to fetch dynamically imported module: /assets/users-1.js");
    const open = async () => {
      const page = lazyRouteComponent(() => Promise.reject(missing)) as ((props: object) => unknown) & {
        preload: () => Promise<void>;
      };
      await page.preload();
      try {
        page({});
      } catch (thrown) {
        return { thrown };
      }
    };
    expect((await open())?.thrown).toBeInstanceOf(Promise);
    expect((await open())?.thrown).toBe(missing);
    expect(reload).toHaveBeenCalledOnce();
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

  it("drops an empty value from a link", () => {
    const { stringifySearch } = router.options;
    expect(stringifySearch?.({ q: "", page: undefined })).toBe("");
    expect(stringifySearch?.({ q: "1.50" })).toBe("?q=1.50");
  });
});
