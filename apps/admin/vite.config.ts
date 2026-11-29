import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";

export default defineConfig({
  envDir: "../..",
  plugins: [
    tanstackStart({
      spa: { enabled: true, maskPath: "/admin-login", prerender: { outputPath: "/index.html" } },
    }),
    react(),
    tailwindcss(),
  ],
  environments: {
    client: {
      build: {
        modulePreload: { polyfill: false },
        rolldownOptions: {
          output: { codeSplitting: { groups: [{ name: "initial", tags: ["$initial"] }] } },
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
});
