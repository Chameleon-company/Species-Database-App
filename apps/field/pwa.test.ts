import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const outDir = mkdtempSync(join(tmpdir(), "field-pwa-"));

const pngSize = (file: string) => {
  const data = readFileSync(file);
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
};

describe("production build", () => {
  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    await build({
      root: import.meta.dirname,
      logLevel: "silent",
      build: { outDir, emptyOutDir: true },
    });
  }, 60_000);

  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(outDir, { recursive: true });
  });

  it("precaches the app shell and nothing else", () => {
    const worker = readFileSync(join(outDir, "sw.js"), "utf8");
    const precached = [...worker.matchAll(/url:"([^"]+)"/g)].map(([, url]) => url).sort();
    const chunks = readdirSync(join(outDir, "assets"))
      .filter((name) => /\.(js|css)$/.test(name))
      .map((name) => `assets/${name}`);
    expect(precached).toEqual([...chunks, "index.html", "manifest.webmanifest"].sort());
  });

  it("ships every manifest icon at the size the manifest states", () => {
    const manifest = JSON.parse(readFileSync(join(outDir, "manifest.webmanifest"), "utf8")) as {
      icons: { src: string; sizes: string }[];
    };
    expect(manifest.icons.map(({ src }) => pngSize(join(outDir, src)))).toEqual(
      manifest.icons.map(({ sizes }) => sizes),
    );
  });
});
