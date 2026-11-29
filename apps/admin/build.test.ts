import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { build, type Rolldown } from "vite";
import { beforeAll, describe, expect, it } from "vitest";

let page = "";
let styles = "";

beforeAll(async () => {
  const result = await build({ root: import.meta.dirname, logLevel: "silent", build: { write: false } });
  const { output } = [result].flat()[0] as Rolldown.RolldownOutput;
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
