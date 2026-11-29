import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { h, type VNode } from "preact";
import { renderToString } from "preact-render-to-string";
import { build, createLogger, createServer, type ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tsxDocument } from "./tsx-document.ts";

const root = join(import.meta.dirname, "../fixture/app");

const renderPreact = (document: () => unknown) => renderToString(h(document as () => VNode, {}));

const options = (file: string, render = renderPreact) => ({
  root,
  configFile: false as const,
  oxc: { jsx: { runtime: "automatic" as const, importSource: "preact" } },
  plugins: [
    tsxDocument({
      file: join(root, file),
      jsxImportSource: "preact",
      render,
    }),
  ],
});

const buildPage = async (file: string, render = renderPreact) => {
  const result = await build({
    ...options(file, render),
    logLevel: "silent",
    build: { write: false },
  });
  const { output } = [result].flat()[0] as Extract<typeof result, { output: unknown }>;
  const page = output.find(({ fileName }) => fileName === "index.html");
  return page?.type === "asset" ? String(page.source) : undefined;
};

describe("build", () => {
  it("writes index.html from the TSX page and points it at the built script", async () => {
    const page = await buildPage("document.tsx");
    expect(page).toMatch(/^<!doctype html><html lang="en"><head>/);
    expect(page).toContain("<title>Fixture page</title>");
    expect(page).toMatch(/<script type="module"[^>]* src="\/assets\/index-[^"]+\.js">/);
    expect(page).not.toContain("main.tsx");
  });

  it("fails when the page has no module script", async () => {
    await expect(buildPage("broken.tsx")).rejects.toThrow(
      "broken.tsx rendered a page with no module script",
    );
  });

  it.each([
    ["head", '<header></header><body><script type="module" src="/src/main.tsx"></script></body>'],
    ["body", '<head></head><bodyguard><script type="module" src="/src/main.tsx"></script>'],
    ["module script", '<head><link type="module"></head><body><script></script></body>'],
  ])("fails when another element stands in for the %s", async (part, page) => {
    await expect(buildPage("document.tsx", () => page)).rejects.toThrow(`with no ${part}`);
  });

  it("fails when the page file does not exist", async () => {
    await expect(buildPage("missing.tsx")).rejects.toThrow("missing.tsx");
  });
});

describe("dev server", () => {
  let cacheDir: string;
  let server: ViteDevServer | undefined;
  const errors: string[] = [];

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    cacheDir = mkdtempSync(join(tmpdir(), "tsx-document-"));
    errors.length = 0;
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.unstubAllEnvs();
    rmSync(cacheDir, { recursive: true });
  });

  const start = async (file: string) => {
    const customLogger = createLogger("error");
    customLogger.error = (message) => errors.push(message);
    server = await createServer({
      ...options(file),
      cacheDir,
      customLogger,
      server: { host: "127.0.0.1", port: 0 },
    });
    await server.listen();
    const sent = vi.spyOn(server.ws, "send");
    const url = (path: string) => new URL(path, server?.resolvedUrls?.local[0]);
    const get = (path: string, headers: Record<string, string> = { accept: "text/html" }) =>
      fetch(url(path), { headers });
    return { server, get, sent };
  };

  const crawl = async (
    get: (path: string, headers?: Record<string, string>) => Promise<Response>,
    path: string,
    seen = new Map<string, number>(),
  ): Promise<Map<string, number>> => {
    const response = await get(path, { accept: "*/*", "sec-fetch-dest": "script" });
    seen.set(path, response.status);
    const code = await response.text();
    for (const [, next] of code.matchAll(/(?:from|import)\s*"(\/[^"]+)"/g))
      if (!seen.has(next)) await crawl(get, next, seen);
    return seen;
  };

  it("leaves a change to a module that the page does not import to Vite", async () => {
    const { server, get, sent } = await start("document.tsx");
    await get("/");
    const changed = new Promise<string>((resolve) => server.watcher.on("change", resolve));
    const now = new Date();
    utimesSync(join(root, "src/counter.tsx"), now, new Date(now.getTime() + 1_000));
    expect(await changed).toBe(join(root, "src/counter.tsx"));
    expect(sent).not.toHaveBeenCalledWith({ type: "full-reload" });
  });

  it("finds every dependency before the first page load on a clean cache, with no error", async () => {
    const { server, get, sent } = await start("document.tsx");
    const { depsOptimizer } = server.environments.client;
    await depsOptimizer?.scanProcessing;
    const { discovered, optimized } = depsOptimizer?.metadata ?? {};
    expect(Object.keys({ ...optimized, ...discovered })).toEqual(
      expect.arrayContaining(["preact", "preact/hooks"]),
    );
    expect(await (await get("/")).text()).toContain("<title>Fixture page</title>");
    const scripts = await crawl(get, "/src/main.tsx");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect([...scripts.keys()]).toContainEqual(expect.stringContaining("/src/counter.tsx"));
    expect([...scripts].filter(([, status]) => status !== 200)).toEqual([]);
    expect(sent).not.toHaveBeenCalledWith(expect.objectContaining({ type: "full-reload" }));
    expect(errors).toEqual([]);
  }, 30_000);

  it("serves the page at a deep link, and leaves a missing file as not found", async () => {
    const { get } = await start("document.tsx");
    const page = await get("/species/9");
    expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html"]);
    expect((await get("/missing.png", { accept: "image/*" })).status).toBe(404);
    expect((await get("/missing.js", { accept: "*/*", "sec-fetch-dest": "script" })).status).toBe(
      404,
    );
  });

  it("does not answer a write with the page", async () => {
    const { server } = await start("document.tsx");
    const url = new URL("/index.html", server.resolvedUrls?.local[0]);
    expect((await fetch(url, { method: "POST" })).status).toBe(404);
  });

  it("answers 500 when the page is broken", async () => {
    const { get } = await start("broken.tsx");
    expect((await get("/")).status).toBe(500);
    expect(errors.join()).toContain("no module script");
  });

  it("reloads a page that does not render when any file changes", async () => {
    const { server, get, sent } = await start("broken.tsx");
    await get("/");
    server.watcher.emit("add", join(root, "new.ts"));
    expect(sent).toHaveBeenCalledWith({ type: "full-reload" });
  });

  it.each(["document.tsx", "../title.ts"])("reloads the page when %s changes", async (name) => {
    const { get, sent } = await start("document.tsx");
    await get("/");
    const now = new Date();
    await vi.waitFor(
      () => {
        utimesSync(join(root, name), now, new Date(now.setSeconds(now.getSeconds() + 1)));
        expect(sent).toHaveBeenCalledWith({ type: "full-reload" });
      },
      { timeout: 5_000, interval: 200 },
    );
  });
});
