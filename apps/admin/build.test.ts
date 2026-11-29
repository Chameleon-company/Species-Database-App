import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createBuilder, type Plugin, type Rolldown } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveAdminToken } from "./src/shared/api/adminSession";

const root = import.meta.dirname;
const outDir = mkdtempSync(join(root, "node_modules/.build-test-"));
let page = "";
let chunks: Rolldown.OutputChunk[] = [];
let styles = "";

/** Keeps the browser chunks of the build, before Start renders the page from the server build. */
const collect: Plugin = {
  name: "collect",
  generateBundle(_, bundle) {
    if (this.environment.name === "client")
      chunks = Object.values(bundle).filter((file) => file.type === "chunk");
  },
};

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  const builder = await createBuilder({ root, logLevel: "silent", plugins: [collect], build: { outDir } });
  await builder.buildApp();
  const dist = join(outDir, "client");
  page = readFileSync(join(dist, "index.html"), "utf8");
  styles = readdirSync(join(dist, "assets"))
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(dist, "assets", name), "utf8"))
    .join("");
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(outDir, { recursive: true });
});

describe("the built page", () => {
  it("holds the skeleton", () => {
    expect(page).toContain('<div class="in-[.signed-out]:hidden">');
  });

  it("has a style for each class that the skeleton needs", () => {
    for (const rule of ["in-\\[\\.signed-out\\]\\:hidden", "animate-pulse"])
      expect(styles).toContain(rule);
  });
});

describe("the font sizes", () => {
  it.each([
    ["text-label", "font-size:.6875rem", "line-height:1.5", "letter-spacing:.06em", "font-weight:700"],
    ["text-compact", "font-size:.8125rem", "line-height:1.5"],
    ["text-title", "font-size:1.625rem", "line-height:1.2", "letter-spacing:-.02em", "font-weight:700"],
  ])("%s keeps its size and modifiers", (name, ...parts) => {
    const rule = styles.match(new RegExp(`\\.${name}\\{([^}]*)\\}`))?.[1] ?? "";
    for (const part of parts) expect(rule.replace(/var\(--[^,)]+, ?/g, "")).toContain(part);
  });
});

describe("the page chunks", () => {
  const files = readdirSync(new URL("src/routes/_admin", import.meta.url))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `_admin/${name}`);

  it.each([...files, "_admin.tsx", "admin-login.tsx"])("%s loads as its own chunk", (file) => {
    const split = (id: string) => id.includes("?tsr-split") && id.includes("/routes/");
    const own = chunks.filter(({ moduleIds }) => moduleIds.some((id) => id.includes(`/routes/${file}?tsr-split`)));
    expect(own).not.toEqual([]);
    for (const { isEntry, isDynamicEntry, moduleIds } of own) {
      expect([isEntry, isDynamicEntry]).toEqual([false, true]);
      expect(moduleIds.filter((id) => split(id) && !id.includes(`/routes/${file}?`))).toEqual([]);
    }
  });
});

describe("the session script", () => {
  const signedOut = (token?: string) => {
    const items = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
    };
    vi.stubGlobal("localStorage", localStorage);
    if (token !== undefined) saveAdminToken(token);
    const classes: string[] = [];
    const script = page.match(/<script[^>]*>(if \(!localStorage[^<]*)<\/script>/)?.[1] ?? "";
    expect(page.indexOf(script)).toBeLessThan(page.indexOf("<body"));
    runInNewContext(script, {
      localStorage,
      document: {
        currentScript: { remove: () => undefined },
        documentElement: { classList: { add: (name: string) => classes.push(name) } },
      },
    });
    return classes.includes("signed-out");
  };

  it.each([undefined, "", "  "])("hides the skeleton with the token %j", (token) => {
    expect(signedOut(token)).toBe(true);
  });

  it("keeps the skeleton with a token", () => {
    expect(signedOut("token")).toBe(false);
  });
});
