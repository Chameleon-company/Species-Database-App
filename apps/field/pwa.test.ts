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

const memoryCache = () => {
  const entries = new Map<string, Response>();
  const href = (request: Request | string) =>
    typeof request === "string" ? new URL(request, origin).href : request.url;
  return {
    match: (request: Request | string) => Promise.resolve(entries.get(href(request))?.clone()),
    put: (request: Request, response: Response) =>
      Promise.resolve(void entries.set(href(request), response)),
    keys: () => Promise.resolve([...entries.keys()].map((url) => new Request(url))),
    delete: (request: Request) => Promise.resolve(entries.delete(href(request))),
  };
};

/** Runs the built `sw.js` in a context with stub worker globals. Only `install` has a network. */
const runWorker = async () => {
  const cache = memoryCache();
  let online = true;
  const listeners = new Map<string, Listener[]>();
  const skipWaiting = vi.fn();
  const scope: Record<string, unknown> = {
    location: new URL(`${origin}/sw.js`),
    registration: { scope: `${origin}/` },
    skipWaiting,
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    caches: { ...cache, open: () => Promise.resolve(cache), keys: () => Promise.resolve([]) },
    fetch: ({ url }: Request) =>
      online
        ? Promise.resolve(new Response(readFileSync(join(outDir, new URL(url).pathname), "utf8")))
        : Promise.reject(new Error("no network")),
    ExtendableEvent: class {},
    setTimeout,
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
  const pending: Promise<unknown>[] = [];
  dispatch("install", {
    type: "install",
    waitUntil: (done: Promise<unknown>) => pending.push(done),
  });
  await Promise.all(pending);
  online = false;
  const answer = async (path: string) => {
    const responses: Promise<Response>[] = [];
    dispatch("fetch", {
      request: { url: `${origin}${path}`, method: "GET", mode: "navigate" },
      respondWith: (response: Promise<Response>) => responses.push(response),
      waitUntil: () => undefined,
    });
    return (await responses[0])?.text();
  };
  return { dispatch, answer, skipWaiting };
};

/** The classes that Tailwind makes from the names in `src/index.css`. */
const themed = [
  "bg-background",
  "bg-card",
  "bg-primary",
  "border-border",
  "border-primary",
  "shadow-prompt",
  "text-foreground",
  "text-primary",
  "text-primary-foreground",
];

const sources = () =>
  readdirSync(join(import.meta.dirname, "src"), { recursive: true, encoding: "utf8" })
    .filter((name) => /^(?!.*\.test\.).*\.tsx$/.test(name))
    .map((name) => readFileSync(join(import.meta.dirname, "src", name), "utf8"));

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
    expect(page).toMatch(/<div id="app"[^>]* tabindex="-1"/);
    expect(page).toMatch(/<div id="app"[^>]* class="outline-none"/);
    expect(page).toMatch(/<div id="update"[^>]* role="status"/);
    expect(page).toMatch(/<div id="update"[^>]* aria-atomic="false"/);
    expect(page).toContain(`<meta name="theme-color" content="${manifest.theme_color}" />`);
    const [sheet] = readdirSync(join(outDir, "assets")).filter((name) => name.endsWith(".css"));
    expect(page).toContain(`href="/assets/${sheet}"`);
    const css = readFileSync(join(outDir, "assets", sheet ?? ""), "utf8");
    expect(css).toContain(`--color-primary:${manifest.theme_color}`);
    const used = [page, ...sources()].join("\n").split(/["'`\s=<>{}(),]+/);
    for (const name of themed) {
      expect(used).toContain(name);
      expect(css).toContain(`.${name}{`);
    }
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
    const page = readFileSync(join(outDir, "index.html"), "utf8");
    const pages = [
      "/",
      "/index.html",
      "/index.html?",
      "/index.html?ref=a",
      "/species/9",
      "/species/9?q=a.b",
      "/a/b/c/",
    ];
    const files = [
      "/icons/icon-192.png",
      "/photo.jpg?w=100",
      "/robots.txt",
      "/index.html.map",
      "/index.html/x",
      "/a/index.html",
      "/.well-known/assetlinks",
      "/assets/missing.js",
    ];
    expect(await Promise.all(pages.map(answer))).toEqual(pages.map(() => page));
    expect(await Promise.all(files.map(answer))).toEqual(files.map(() => undefined));
  });
});
