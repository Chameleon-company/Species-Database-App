import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import {
  createImageResolver,
  extractPageImage,
  isPublicAddress,
  type Resolve,
} from "../src/resolve-image.ts";
import { createLocalDb } from "./local-db.ts";

const SITE = "127.0.0.2";

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "192.0.0.1",
    "192.0.2.1",
    "198.18.0.1",
    "224.0.0.1",
    "239.255.255.250",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::1",
    "2001:db8::1",
    "2001::1",
    "3fff::1",
    "not an address",
    "",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["8.8.8.8", "1.1.1.1", "93.184.215.14", "2606:4700:4700::1111", "2001:4860:4860::8888"])(
    "allows %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe("extractPageImage", () => {
  it.each([
    ['<meta property="og:image" content="/a.jpg">', "/a.jpg"],
    ["<META content='/b.jpg' property='og:image'>", "/b.jpg"],
    ['<meta name="twitter:image" content="/c.jpg">', "/c.jpg"],
    ['<meta content="/d.jpg" name="twitter:image">', "/d.jpg"],
    ['<meta property="og:image" content="/e.jpg?a=1&amp;b=2">', "/e.jpg?a=1&b=2"],
    [
      '<meta name="twitter:image" content="/t.jpg"><meta property="og:image" content="/o.jpg">',
      "/o.jpg",
    ],
  ])("finds the image in %s", (html, image) => {
    expect(extractPageImage(html)).toBe(image);
  });

  it.each(["<meta ", '<meta property="og:image" ', '<meta content="x" ', "<meta> "])(
    "reads 1 MB of %j in under a second",
    (unit) => {
      const started = performance.now();
      extractPageImage(unit.repeat(Math.ceil((1024 * 1024) / unit.length)));
      expect(performance.now() - started).toBeLessThan(1000);
    },
  );

  it("skips a tag over 2 KB", () => {
    const long = `<meta property="og:image" content="/long.jpg" data-x="${"x".repeat(2048)}">`;
    expect(extractPageImage(`${long}<meta property="og:image" content="/short.jpg">`)).toBe(
      "/short.jpg",
    );
  });

  it("finds nothing in a page without the tags", () => {
    expect(extractPageImage('<img src="/a.jpg">')).toBeNull();
  });
});

const servers: Server[] = [];

async function serve(handler: RequestListener, host = SITE) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as AddressInfo).port;
}

afterAll(() => Promise.all(servers.map((server) => new Promise((done) => server.close(done)))));

const NAMES: Record<string, string[]> = {
  "site.test": [SITE],
  "private.test": ["10.0.0.1"],
  "loopback.test": ["127.0.0.1"],
  "metadata.test": ["169.254.169.254"],
  "ipv6.test": ["::1"],
  "mixed.test": [SITE, "10.0.0.1"],
};

const fakeResolve: Resolve = async (host) => {
  const addresses = NAMES[host];
  if (!addresses) throw new Error(`no such host ${host}`);
  return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};

const resolveImage = createImageResolver({
  resolve: fakeResolve,
  isPublic: (address) => address === SITE || isPublicAddress(address),
  timeoutMs: 1000,
});

const html =
  (body: string): RequestListener =>
  (_, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(body);
  };

const redirect =
  (location: string, status = 302): RequestListener =>
  (_, res) => {
    res.writeHead(status, { Location: location });
    res.end();
  };

describe("createImageResolver", () => {
  let port = 0;
  let page = "";

  beforeAll(async () => {
    port = await serve((req, res) => {
      if (req.url === "/photo.jpg") {
        res.writeHead(200, { "Content-Type": "image/jpeg" });
        res.end("not really a jpeg");
      } else if (req.url === "/agent") {
        html(`<meta property="og:image" content="/${req.headers["user-agent"]}">`)(req, res);
      } else {
        html('<meta property="og:image" content="/photo.jpg">')(req, res);
      }
    });
    page = `http://site.test:${port}`;
  });

  it("answers a direct image link with the link itself", async () => {
    expect(await resolveImage(`${page}/photo.jpg`)).toEqual({
      status: 200,
      body: { resolved_url: `${page}/photo.jpg` },
    });
  });

  it("answers a page with its og:image, resolved against the page", async () => {
    expect(await resolveImage(`${page}/article`)).toEqual({
      status: 200,
      body: { resolved_url: `${page}/photo.jpg` },
    });
  });

  it("sends Flask's User-Agent", async () => {
    const reply = await resolveImage(`${page}/agent`);
    expect((reply.body as { resolved_url: string }).resolved_url).toContain("SpeciesDBBot/1.0");
  });

  it("needs a url", async () => {
    expect(await resolveImage(undefined)).toEqual({
      status: 400,
      body: { error: "url query param required" },
    });
  });

  it.each([
    "ftp://site.test/a.jpg",
    "file:///etc/passwd",
    "not a url",
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://10.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[fe80::1]/",
    "http://private.test/",
    "http://loopback.test/",
    "http://metadata.test/",
    "http://ipv6.test/",
    "http://mixed.test/",
    "http://unknown.test/",
  ])("refuses %s before any request", async (url) => {
    expect(await resolveImage(url)).toEqual({
      status: 400,
      body: { error: "url points to a disallowed destination" },
    });
  });

  it.each([
    "http://127.0.0.1/",
    "http://10.0.0.1/",
    "http://169.254.169.254/",
    "http://[::1]/",
    "http://private.test/",
    "http://ipv6.test/",
    "file:///etc/passwd",
  ])("refuses a redirect to %s", async (target) => {
    const from = await serve(redirect(target));
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 400,
      body: { error: "redirect points to a disallowed destination" },
    });
  });

  it("follows a relative redirect", async () => {
    const from = await serve((req, res) =>
      req.url === "/new"
        ? html('<meta property="og:image" content="/img.png">')(req, res)
        : redirect("/new", 301)(req, res),
    );
    expect(await resolveImage(`http://site.test:${from}/old`)).toEqual({
      status: 200,
      body: { resolved_url: `http://site.test:${from}/img.png` },
    });
  });

  it("makes at most 5 requests", async () => {
    let requests = 0;
    const from = await serve((req, res) => {
      requests++;
      redirect(`/hop${requests}`)(req, res);
    });
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 502,
      body: { error: "too many redirects" },
    });
    expect(requests).toBe(5);
  });

  it("answers 502 for a redirect without a Location", async () => {
    const from = await serve((_, res) => {
      res.writeHead(302);
      res.end();
    });
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 502,
      body: { error: "redirect with no location" },
    });
  });

  it("connects to the address it checked, with one lookup per request", async () => {
    const flips: string[][] = [[SITE], ["10.0.0.1"]];
    let calls = 0;
    const rebinding = createImageResolver({
      resolve: async () => {
        const addresses = flips[Math.min(calls++, flips.length - 1)];
        return addresses.map((address) => ({ address, family: 4 }));
      },
      isPublic: (address) => address === SITE || isPublicAddress(address),
    });
    expect(await rebinding(`http://rebind.test:${port}/photo.jpg`)).toEqual({
      status: 200,
      body: { resolved_url: `http://rebind.test:${port}/photo.jpg` },
    });
    expect(calls).toBe(1);
    expect(await rebinding(`http://rebind.test:${port}/photo.jpg`)).toEqual({
      status: 400,
      body: { error: "url points to a disallowed destination" },
    });
  });

  it.each([
    "http://127.0.0.1/a.jpg",
    "http://[::1]/a.jpg",
    "http://private.test/a.jpg",
    "javascript:alert(1)",
  ])("refuses a page image at %s", async (image) => {
    const from = await serve(html(`<meta property="og:image" content="${image}">`));
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 400,
      body: { error: "extracted image url points to a disallowed destination" },
    });
  });

  it("answers 404 for a page without an image", async () => {
    const from = await serve(html("<p>no image</p>"));
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 404,
      body: { error: "could not find an image on this page" },
    });
  });

  it("reads a page only up to 1 MB", async () => {
    const tag = '<meta property="og:image" content="/late.jpg">';
    let sent = 0;
    const from = await serve((_, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      const chunk = "x".repeat(64 * 1024);
      const write = () => {
        while (sent < 64 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once("drain", write);
        }
        res.end(tag);
      };
      write();
    });
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 404,
      body: { error: "could not find an image on this page" },
    });
    expect(sent).toBeLessThan(64 * 1024 * 1024);
  });

  it("gives up on a page that stops sending, with no error detail", async () => {
    const from = await serve((_, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.write("<html>");
    });
    const started = Date.now();
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 502,
      body: { error: "failed to fetch url" },
    });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("answers 502 with no error detail when the connection fails", async () => {
    const closed = await serve((req) => req.socket.destroy());
    expect(await resolveImage(`http://site.test:${closed}/`)).toEqual({
      status: 502,
      body: { error: "failed to fetch url" },
    });
  });
});

describe("GET /api/resolve-image", () => {
  const local = createLocalDb();
  afterAll(() => local.close());
  const pass = async (_: unknown, next: () => Promise<void>) => next();

  it("refuses a caller without a session", async () => {
    const res = await createApp({ db: local.db }).request("/api/resolve-image?url=x");
    expect(res.status).toBe(401);
  });

  it("answers 503 when the app has no resolver", async () => {
    const res = await createApp({ db: local.db, guardAdmin: pass }).request(
      "/api/resolve-image?url=x",
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "image lookup is not configured" });
  });

  it("passes the url to the resolver and sends its reply", async () => {
    const app = createApp({
      db: local.db,
      guardAdmin: pass,
      resolveImage: async (url) => ({ status: 200, body: { resolved_url: `seen ${url}` } }),
    });
    const res = await app.request(`/api/resolve-image?url=${encodeURIComponent("a b")}`);
    expect(await res.json()).toEqual({ resolved_url: "seen a b" });
  });
});
