import { readdirSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { build, type Rolldown } from "vite";
import { beforeAll, describe, expect, it } from "vitest";

let page = "";
let chunks: Rolldown.OutputChunk[] = [];
let styles = "";

beforeAll(async () => {
  const result = await build({ root: import.meta.dirname, logLevel: "silent", build: { write: false } });
  const { output } = [result].flat()[0] as Rolldown.RolldownOutput;
  chunks = output.filter((file) => file.type === "chunk");
  const asset = (end: string) =>
    output.flatMap((file) => (file.type === "asset" && file.fileName.endsWith(end) ? [String(file.source)] : []))[0] ?? "";
  page = asset("index.html");
  styles = asset(".css");
}, 60_000);

describe("the built page", () => {
  it("holds the skeleton and the script that hides it", () => {
    expect(page).toContain('id="page-skeleton"');
    expect(page).toContain('<script src="/session.js">');
  });

  it("has a style for each class that the skeleton needs", () => {
    for (const rule of ["peer-not-empty\\:hidden", "in-\\[\\.signed-out\\]\\:hidden", "animate-pulse"])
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

describe("session.js", () => {
  const signedOut = (token: string | null) => {
    const classes: string[] = [];
    runInNewContext(readFileSync(new URL("public/session.js", import.meta.url), "utf8"), {
      localStorage: { getItem: (key: string) => (key === "admin_token" ? token : null) },
      document: { documentElement: { classList: { add: (name: string) => classes.push(name) } } },
    });
    return classes.includes("signed-out");
  };

  it.each([null, "", "  "])("hides the skeleton with the token %j", (token) => {
    expect(signedOut(token)).toBe(true);
  });

  it("keeps the skeleton with a token", () => {
    expect(signedOut("token")).toBe(false);
  });
});
