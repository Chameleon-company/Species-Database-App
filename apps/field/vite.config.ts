import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { firstLoadBudget } from "./first-load-budget.ts";
import { pwaOptions } from "./pwa.ts";

export default defineConfig({
  envDir: "../..",
  plugins: [preact(), tailwindcss(), VitePWA(pwaOptions), firstLoadBudget({ maxGzipKiB: 50 })],
  build: {
    target: "chrome111",
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
  },
});
