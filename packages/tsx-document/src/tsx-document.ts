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
 * Renders `index.html` from the default export of `file`. The build and the dev server read it as
 * the entry page. Throws when the output has no head, no body or no module script. The dev server
 * reloads the page when `file` or a module it imports by path changes. A package import stays as first
 * loaded until the server restarts.
 */
export function tsxDocument({ file, jsxImportSource, render }: Options): Plugin {
  let config: ResolvedConfig;
  let id = "";
  let watch: (files: string[]) => void = () => undefined;
  const watched = new Set([normalizePath(file)]);
  const html = async () => {
    const { module, dependencies } = await runnerImport<{ default: () => unknown }>(file, {
      configFile: false,
      root: config.root,
      resolve: { alias: config.resolve.alias },
      oxc: { jsx: { runtime: "automatic", importSource: jsxImportSource } },
    });
    for (const dependency of dependencies) watched.add(normalizePath(dependency));
    watch([...watched]);
    const output = `<!doctype html>${render(module.default)}`;
    for (const [part, pattern] of parts)
      if (!pattern.test(output)) throw new Error(`${file} rendered a page with no ${part}`);
    return output;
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
      server.watcher.on("change", (path) => {
        if (watched.has(normalizePath(path))) server.ws.send({ type: "full-reload" });
      });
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
