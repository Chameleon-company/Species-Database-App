import { resolve } from "node:path";
import { h, type VNode } from "preact";
import { renderToString } from "preact-render-to-string";
import { tsxDocument } from "@sda/tsx-document/tsx-document";
import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { firstLoadBudget } from "./first-load-budget.ts";
import { pwaOptions } from "./pwa.ts";

export default defineConfig({
  envDir: "../..",
  plugins: [
    tsxDocument({
      file: resolve(import.meta.dirname, "document.tsx"),
      jsxImportSource: "preact",
      render: (document) => renderToString(h(document as () => VNode, {})),
    }),
    preact(),
    tailwindcss(),
    VitePWA(pwaOptions),
    firstLoadBudget({ maxGzipKiB: 50 }),
  ],
  build: {
    target: "chrome111",
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
  },
});
