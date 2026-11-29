import { resolve } from "node:path";
import { normalizePath, runnerImport, type Plugin, type ResolvedConfig } from "vite";

type Options = {
  file: string;
  jsxImportSource: string;
  render: (document: () => unknown) => string;
};

/**
 * Renders `index.html` from the default export of `file`. The build and the dev server read it as
 * the entry page. Throws when the output has no head, no body or no module script.
 */
export function tsxDocument({ file, jsxImportSource, render }: Options): Plugin {
  let config: ResolvedConfig;
  let id = "";
  const html = async () => {
    const { module } = await runnerImport<{ default: () => unknown }>(file, {
      configFile: false,
      root: config.root,
      resolve: { alias: config.resolve.alias },
      oxc: { jsx: { runtime: "automatic", importSource: jsxImportSource } },
    });
    const output = `<!doctype html>${render(module.default)}`;
    for (const part of ["<head", "<body", 'type="module"'])
      if (!output.includes(part)) throw new Error(`${file} rendered a page with no ${part}`);
    return output;
  };
  return {
    name: "tsx-document",
    enforce: "pre",
    config: () => ({ optimizeDeps: { entries: ["src/**/*.{ts,tsx}"] } }),
    configResolved(resolved) {
      config = resolved;
      id = normalizePath(resolve(resolved.root, "index.html"));
    },
    resolveId: (source) =>
      source === "index.html" || normalizePath(source) === id ? id : undefined,
    load: (source) => (source === id ? html() : undefined),
    configureServer(server) {
      server.watcher.add(file);
      server.watcher.on("change", (path) => {
        if (normalizePath(path) === normalizePath(file)) server.ws.send({ type: "full-reload" });
      });
      return () => {
        server.middlewares.use(async (req, res, next) => {
          if (req.method !== "GET" && req.method !== "HEAD") return next();
          try {
            const page = await server.transformIndexHtml(req.originalUrl ?? "/", await html());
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
