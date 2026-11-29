import { resolve } from "node:path";
import { normalizePath, runnerImport, type Plugin, type ResolvedConfig } from "vite";

type Options = {
  file: string;
  jsxImportSource: string;
  render: (document: () => unknown) => string;
};

const parts = [
  ["head", /<head[\s>]/],
  ["body", /<body[\s>]/],
  ["module script", /<script[^>]*\stype="module"/],
] as const;

/**
 * Renders `index.html` from the default export of `file`.
 * The build and the dev server read it as the entry page.
 * Throws when the output has no head, no body or no module script.
 * The dev server reloads the page when `file` or a module it imports by path changes.
 * While the latest render fails, a change to any file reloads it.
 * A package import stays as first loaded until a restart.
 */
export function tsxDocument({ file, jsxImportSource, render }: Options): Plugin {
  let config: ResolvedConfig;
  let id = "";
  let watch: (files: string[]) => void = () => undefined;
  const watched = new Set([normalizePath(file)]);
  let latest = 0;
  let broken = false;
  const page = async () => {
    const { module, dependencies } = await runnerImport<{ default: () => unknown }>(file, {
      configFile: false,
      root: config.root,
      resolve: { alias: config.resolve.alias },
      oxc: { jsx: { runtime: "automatic", importSource: jsxImportSource } },
    });
    const added = dependencies.map(normalizePath).filter((path) => !watched.has(path));
    for (const path of added) watched.add(path);
    watch(added);
    const output = `<!doctype html>${render(module.default)}`;
    for (const [part, pattern] of parts)
      if (!pattern.test(output)) throw new Error(`${file} rendered a page with no ${part}`);
    return output;
  };
  const html = async () => {
    const run = ++latest;
    const settle = (failed: boolean) => {
      if (run === latest) broken = failed;
    };
    try {
      const output = await page();
      settle(false);
      return output;
    } catch (error) {
      settle(true);
      throw error;
    }
  };
  return {
    name: "tsx-document",
    enforce: "pre",
    config: () => ({ optimizeDeps: { entries: ["src/**/*.{ts,tsx}", "!**/*.test.*"] } }),
    configResolved(resolved) {
      config = resolved;
      id = normalizePath(resolve(resolved.root, "index.html"));
    },
    resolveId: (source) =>
      source === "index.html" || normalizePath(source) === id ? id : undefined,
    load: (source) => (source === id ? html() : undefined),
    configureServer(server) {
      watch = (files) => server.watcher.add(files);
      watch([file]);
      const reload = (path: string) => {
        if (broken || watched.has(normalizePath(path))) server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("change", reload).on("add", reload).on("unlink", reload);
      return () => {
        server.middlewares.use(async (req, res, next) => {
          const isRead = req.method === "GET" || req.method === "HEAD";
          const isPage = isRead && req.url?.split("?")[0] === "/index.html";
          if (!isPage || req.headers["sec-fetch-dest"] === "script") return next();
          try {
            const page = await server.transformIndexHtml(
              "/index.html",
              await html(),
              req.originalUrl,
            );
            res.setHeader("content-type", "text/html");
            res.end(page);
          } catch (error) {
            next(error);
          }
        });
      };
    },
  };
}
