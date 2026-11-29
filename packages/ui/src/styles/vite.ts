import { relative, resolve } from "node:path";
import { normalizePath, runnerImport, type Plugin } from "vite";

const src = resolve(import.meta.dirname, "..");
const id = normalizePath(resolve(import.meta.dirname, "virtual.css"));
const inputs = ["styles.ts", "tokens.ts"].map((file) =>
  normalizePath(resolve(import.meta.dirname, file)),
);

/**
 * Serves `virtual:styles.css`, the output of `styles.ts`. Tailwind scans the shared components,
 * the shared hooks and `sources`, which are absolute paths. Tailwind reads `@source` as a glob, so
 * the stylesheet holds paths relative to this folder. A change to `styles.ts` or `tokens.ts`
 * reloads the dev page.
 */
export function uiStyles(sources: string[]): Plugin {
  const scanned = [resolve(src, "components"), resolve(src, "hooks"), ...sources].map((source) =>
    normalizePath(relative(import.meta.dirname, source)),
  );
  return {
    name: "ui-styles",
    enforce: "pre",
    resolveId: (source) => (source === "virtual:styles.css" ? id : undefined),
    async load(source) {
      if (source !== id) return;
      inputs.forEach((file) => this.addWatchFile(file));
      const { module } = await runnerImport<typeof import("./styles.ts")>(
        resolve(import.meta.dirname, "styles.ts"),
        { configFile: false, root: src },
      );
      return module.styles(scanned);
    },
    configureServer(server) {
      server.watcher.add(inputs);
      server.watcher.on("change", (file) => {
        if (!inputs.includes(normalizePath(file))) return;
        for (const { moduleGraph } of Object.values(server.environments)) {
          const module = moduleGraph.getModuleById(id);
          if (module) moduleGraph.invalidateModule(module);
        }
        server.ws.send({ type: "full-reload" });
      });
    },
  };
}
