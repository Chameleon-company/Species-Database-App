import { resolve } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { tsxDocument } from "@sda/tsx-document/tsx-document";
import { uiStyles } from "@sda/ui/styles/vite";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

const documentFile = resolve(import.meta.dirname, "document.tsx");
const src = resolve(import.meta.dirname, "src");

export default defineConfig({
  envDir: "../..",
  plugins: [
    uiStyles([src, documentFile]),
    tsxDocument({
      file: documentFile,
      jsxImportSource: "react",
      render: (document) => renderToStaticMarkup(createElement(document as ComponentType)),
    }),
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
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
      "@": src,
    },
  },
});
