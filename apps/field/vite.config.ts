import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import preact from "@preact/preset-vite";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { firstLoadBudget } from "./first-load-budget.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const litertWasmDirectory = fileURLToPath(
  new URL("./node_modules/@litertjs/core/wasm/", import.meta.url),
);
const modelFileName = "species_detector_mobilenetv2.tflite";
const modelPath = join(repoRoot, "ml", "training", modelFileName);
const labelsPath = join(repoRoot, "ml", "training", "class_labels.txt");
const evaluationDirectory = join(repoRoot, "ml", "evaluation");
const evaluationResultsPath = join(repoRoot, "ml", "evaluation_results.csv");

const litertRuntimeFiles = [
  "litert_wasm_internal.js",
  "litert_wasm_internal.wasm",
  "litert_wasm_compat_internal.js",
  "litert_wasm_compat_internal.wasm",
];

let isBuild = false;
function litertRuntime(): Plugin {
  return {
    name: "litert-runtime",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    configureServer(server) {
      server.middlewares.use("/__evaluation_results.csv", (_request, response) => {
        response.setHeader("Content-Type", "text/csv; charset=utf-8");
        response.end(readFileSync(evaluationResultsPath));
      });

      server.middlewares.use("/__evaluation", (request, response) => {
        try {
          const requestedPath = decodeURIComponent(
            (request.url ?? "/").split("?")[0].replace(/^\/+/, ""),
          );
          const segments = requestedPath.split("/");

          if (segments.length !== 2 || segments.some((segment) => !segment)) {
            response.statusCode = 400;
            response.end("Invalid evaluation image path.");
            return;
          }

          const imagePath = resolve(evaluationDirectory, ...segments);
          const relativePath = relative(evaluationDirectory, imagePath);

          if (
            relativePath.startsWith("..") ||
            isAbsolute(relativePath) ||
            !imagePath.toLowerCase().endsWith(".webp")
          ) {
            response.statusCode = 404;
            response.end("Evaluation image not found.");
            return;
          }

          response.setHeader("Content-Type", "image/webp");
          response.end(readFileSync(imagePath));
        } catch {
          response.statusCode = 404;
          response.end("Evaluation image not found.");
        }
      });

      server.middlewares.use("/litert", (request, response, next) => {
        const fileName = decodeURIComponent((request.url ?? "/").split("?")[0].replace(/^\/+/, ""));

        if (!litertRuntimeFiles.includes(fileName)) {
          next();
          return;
        }

        response.setHeader(
          "Content-Type",
          fileName.endsWith(".wasm") ? "application/wasm" : "text/javascript",
        );
        response.end(readFileSync(join(litertWasmDirectory, fileName)));
      });

      server.middlewares.use(`/${modelFileName}`, (_request, response) => {
        response.setHeader("Content-Type", "application/octet-stream");
        response.end(readFileSync(modelPath));
      });

      server.middlewares.use("/class_labels.txt", (_request, response) => {
        response.setHeader("Content-Type", "text/plain; charset=utf-8");
        response.end(readFileSync(labelsPath));
      });
    },

    buildStart() {
      if (!isBuild) return;
      for (const fileName of litertRuntimeFiles) {
        this.emitFile({
          type: "asset",
          fileName: `litert/${fileName}`,
          source: readFileSync(join(litertWasmDirectory, fileName)),
        });
      }

      this.emitFile({
        type: "asset",
        fileName: modelFileName,
        source: readFileSync(modelPath),
      });

      this.emitFile({
        type: "asset",
        fileName: "class_labels.txt",
        source: readFileSync(labelsPath),
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "");
  const confidenceThreshold = Number(
    process.env.AI_CONFIDENCE_THRESHOLD ?? env.AI_CONFIDENCE_THRESHOLD ?? "0.95",
  );

  if (!Number.isFinite(confidenceThreshold) || confidenceThreshold < 0 || confidenceThreshold > 1) {
    throw new Error("AI_CONFIDENCE_THRESHOLD must be a number between 0 and 1.");
  }

  return {
    envDir: "../..",
    define: {
      __AI_CONFIDENCE_THRESHOLD__: JSON.stringify(confidenceThreshold),
    },
    plugins: [preact(), litertRuntime(), firstLoadBudget({ maxGzipKiB: 50 })],
    build: {
      target: "chrome71",
    },
    server: {
      host: "127.0.0.1",
      port: 5174,
      strictPort: true,
    },
  };
});
