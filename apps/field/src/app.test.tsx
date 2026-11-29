import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { Router } from "wouter-preact";
import { App } from "./app.tsx";

const page = (path: string) =>
  renderToString(
    <Router ssrPath={path}>
      <App />
    </Router>,
  );

describe("App", () => {
  it.each(["/", "/index.html"])("shows the home page at %s", (path) => {
    expect(page(path)).toContain("Loading species…");
  });

  it.each(["/species/9", "/index.htm", "/index.html/x"])(
    "says in English and Tetum that nothing is at %s, with a link to the home page",
    (path) => {
      const html = page(path);
      expect(html).toMatch(/<span lang="en"[^>]*>No results found</);
      expect(html).toMatch(/<span lang="tet"[^>]*>La hetan rezultadu</);
      expect(html).toContain('href="/"');
      expect(html).not.toContain("Loading");
    },
  );
});
