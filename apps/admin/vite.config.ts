import { resolve } from "node:path";
import { uiStyles } from "@sda/ui/styles/vite";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  envDir: "../..",
  plugins: [
    uiStyles([resolve(import.meta.dirname, "src"), resolve(import.meta.dirname, "index.html")]),
    react(),
    tailwindcss(),
  ],
  build: {
    modulePreload: { polyfill: false },
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: "initial", tags: ["$initial"] }] } },
    },
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
});
