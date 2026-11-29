import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { translate } from "@sda/i18n/translate";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const outDir = mkdtempSync(join(tmpdir(), "field-pwa-"));

const pngSize = (file: string) => {
  const data = readFileSync(file);
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
};

const origin = "https://field.test";

type Listener = (event: Record<string, unknown>) => void;

class WorkerRequest extends Request {
  constructor(input: string | Request, init?: RequestInit) {
    super(typeof input === "string" ? new URL(input, origin) : input, init);
  }
}

/** Runs the built `sw.js` in a context with stub worker globals and no network. */
const runWorker = async () => {
  const listeners = new Map<string, Listener[]>();
  const skipWaiting = vi.fn();
  const scope: Record<string, unknown> = {
    location: new URL(`${origin}/sw.js`),
    registration: { scope: `${origin}/` },
    skipWaiting,
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    caches: { match: ({ url }: Request) => Promise.resolve(new Response(url)) },
    fetch: () => Promise.reject(new Error("no network")),
    FetchEvent: class {},
    URL,
    Request: WorkerRequest,
    Response,
    Headers,
  };
  scope["self"] = scope;
  const context = createContext(scope);
  scope["importScripts"] = (url: string) =>
    runInContext(readFileSync(join(outDir, new URL(url).pathname), "utf8"), context);
  runInContext(readFileSync(join(outDir, "sw.js"), "utf8"), context);
  await new Promise((resolve) => setTimeout(resolve));
  const dispatch = (type: string, event: Record<string, unknown>) =>
    listeners.get(type)?.forEach((listener) => listener(event));
  const answer = async (path: string) => {
    const responses: Promise<Response>[] = [];
    dispatch("fetch", {
      request: { url: `${origin}${path}`, method: "GET", mode: "navigate" },
      respondWith: (response: Promise<Response>) => responses.push(response),
      waitUntil: () => undefined,
    });
    const body = await (await responses[0])?.text();
    return body && new URL(body).pathname;
  };
  return { dispatch, answer, skipWaiting };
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

  it("puts the Tetum name in the manifest and links it from the page", () => {
    const manifest = JSON.parse(readFileSync(join(outDir, "manifest.webmanifest"), "utf8")) as {
      lang: string;
      name: string;
      name_localized: Record<string, string>;
      theme_color: string;
    };
    const tetum = translate("tet", "appName");
    expect(manifest).toMatchObject({
      lang: "en",
      name: translate("en", "appName"),
      name_localized: { tet: tetum, pt: tetum, id: tetum },
    });
    const page = readFileSync(join(outDir, "index.html"), "utf8");
    expect(page).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(page).toContain(`<meta name="theme-color" content="${manifest.theme_color}"/>`);
  });

  it("activates a waiting worker only when the page posts SKIP_WAITING", async () => {
    const { dispatch, skipWaiting } = await runWorker();
    dispatch("message", { data: { type: "OTHER" } });
    expect(skipWaiting).not.toHaveBeenCalled();
    dispatch("message", { data: { type: "SKIP_WAITING" } });
    expect(skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("answers page paths from the precache and leaves every file path to the network", async () => {
    const { answer } = await runWorker();
    const pages = ["/", "/index.html", "/species/9", "/species/9?q=a.b", "/a/b/c/"];
    const files = [
      "/icons/icon-192.png",
      "/photo.jpg?w=100",
      "/robots.txt",
      "/.well-known/assetlinks",
      "/assets/missing.js",
    ];
    expect(await Promise.all(pages.map(answer))).toEqual(pages.map(() => "/index.html"));
    expect(await Promise.all(files.map(answer))).toEqual(files.map(() => undefined));
  });
});
