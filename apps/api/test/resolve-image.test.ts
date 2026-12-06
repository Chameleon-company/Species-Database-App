import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import {
  createImageResolver,
  extractPageImage,
  isPublicAddress,
  DnsFailure,
  resolveWith,
  type DnsQueries,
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
    ['<meta property="og:image" content="/f.jpg?a=1&#38;b=2&#x26;c=&quot;">', '/f.jpg?a=1&b=2&c="'],
    ['<meta property="og:image" content="/it\'s.jpg">', "/it's.jpg"],
    ['<meta data-content="/wrong.jpg" property="og:image" content="/right.jpg">', "/right.jpg"],
    [
      '<meta data-property="og:image" content="/wrong.jpg"><meta property="og:image" content="/g.jpg">',
      "/g.jpg",
    ],
    [
      '<metadata property="og:image" content="/wrong.jpg"><meta property="og:image" content="/h.jpg">',
      "/h.jpg",
    ],
    [
      `<meta name="description" content="Add property='og:image' here"><meta property="og:image" content="/i.jpg">`,
      "/i.jpg",
    ],
    ['<meta property="og:image" content="/j.jpg?x=1>2">', "/j.jpg?x=1>2"],
    ["<meta property=og:image content=/k.jpg>", "/k.jpg"],
    ['<meta content="/first.jpg" content="/second.jpg" property="og:image">', "/first.jpg"],
    ['<meta PROPERTY = "OG:IMAGE" CONTENT = "/l.jpg">', "/l.jpg"],
    ['<meta property="og:image" content="/m.jpg?a=1&AMP;b=2">', "/m.jpg?a=1&b=2"],
    [
      '<meta property="og:image" content="/n&#9999999;&#0;&#xD800;.jpg">',
      "/n\ufffd\ufffd\ufffd.jpg",
    ],
    [
      '<meta name="twitter:image" content="/t.jpg"><meta property="og:image" content="/o.jpg">',
      "/o.jpg",
    ],
    [
      `<meta name="description" content="<meta property='og:image' content='/evil.jpg'>"><meta property="og:image" content="/p.jpg">`,
      "/p.jpg",
    ],
    ['<meta\n\tproperty="og:image"\r\n content="/q.jpg"\f>', "/q.jpg"],
    ['<meta property="og:image"content="/r.jpg">', "/r.jpg"],
    ['<meta property\n=\t"og:image" content\r=\f"/r2.jpg">', "/r2.jpg"],
    ['<meta itemprop property="og:image" hidden content="/s.jpg">', "/s.jpg"],
    ['<meta property="og:image" content="/t&#0000047;u&#X41;.jpg">', "/t/uA.jpg"],
    [
      '<meta property="og:image" content="/v&#x10FFFF;&#xD7FF;&#xE000;&#x80;.jpg">',
      "/v\u{10ffff}\ud7ff\ue000\u0080.jpg",
    ],
    [
      '<meta property="og:image" content="/w&#x110000;&#xDFFF;&APOS;.jpg">',
      "/w\ufffd\ufffd&APOS;.jpg",
    ],
  ])("finds the image in %s", (html, image) => {
    expect(extractPageImage(html)).toBe(image);
  });

  const megabyteOf = (unit: string) => unit.repeat(Math.ceil((1024 * 1024) / unit.length));

  it.each([
    megabyteOf("<meta "),
    `${megabyteOf("<meta ")}>`,
    megabyteOf('<meta property="og:image" '),
    `${megabyteOf('<meta property="og:image" ')}>`,
    `<meta ${megabyteOf(' content="')}>`,
    `<meta ${megabyteOf(" content=content=")}>`,
    megabyteOf("<meta> "),
    megabyteOf("<meta a='"),
    `<meta ${megabyteOf(" a=b")}>`,
    `<meta property="og:image" content="${megabyteOf("&#x41;&amp;")}">`,
  ])("reads a hostile page of 1 MB in under 2 seconds (%#)", (page) => {
    const started = performance.now();
    extractPageImage(page);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("reads a tag of any length", () => {
    const image = `/signed.jpg?token=${"x".repeat(4096)}`;
    expect(extractPageImage(`<meta property="og:image" content="${image}">`)).toBe(image);
  });

  it.each([
    '<img src="/a.jpg">',
    `<meta property="og:image" content="/a.jpg><meta property='og:image' content='/b.jpg'>`,
    '<meta property="og:image" content="/a.jpg"',
    '<meta\u00a0 property="og:image" content="/a.jpg">',
  ])("finds nothing in %s", (html) => {
    expect(extractPageImage(html)).toBeNull();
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
  "odd.test": ["odd"],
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

  it.each([301, 302, 303, 307, 308])("follows a %i redirect", async (status) => {
    const from = await serve((req, res) =>
      req.url === "/new"
        ? html('<meta property="og:image" content="/img.png">')(req, res)
        : redirect("/new", status)(req, res),
    );
    expect(await resolveImage(`http://site.test:${from}/old`)).toEqual({
      status: 200,
      body: { resolved_url: `http://site.test:${from}/img.png` },
    });
  });

  it("refuses a redirect to a Location that is not a URL", async () => {
    const from = await serve(redirect("http://["));
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 400,
      body: { error: "redirect points to a disallowed destination" },
    });
  });

  it.each([
    [404, "text/html"],
    [500, "text/html"],
    [404, "image/png"],
  ])("answers 502 for status %i with %s", async (status, type) => {
    const from = await serve((_, res) => {
      res.writeHead(status, { "Content-Type": type });
      res.end('<meta property="og:image" content="/logo.png">');
    });
    expect(await resolveImage(`http://site.test:${from}/`)).toEqual({
      status: 502,
      body: { error: "failed to fetch url" },
    });
  });

  it("drops a user name and password from the URL", async () => {
    let authorization: string | undefined = "not seen";
    const from = await serve((req, res) => {
      authorization = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end();
    });
    expect(await resolveImage(`http://user:secret@site.test:${from}/a.png`)).toEqual({
      status: 200,
      body: { resolved_url: `http://site.test:${from}/a.png` },
    });
    expect(authorization).toBeUndefined();
  });

  it("drops a user name and password from the page image link", async () => {
    const from = await serve(
      html('<meta property="og:image" content="https://user:secret@example.com/a.jpg">'),
    );
    const withPublicDns = createImageResolver({
      resolve: async (host) =>
        host === "example.com" ? [{ address: "93.184.215.14", family: 4 }] : fakeResolve(host),
      isPublic: (address) => address === SITE || isPublicAddress(address),
    });
    expect(await withPublicDns(`http://site.test:${from}/`)).toEqual({
      status: 200,
      body: { resolved_url: "https://example.com/a.jpg" },
    });
  });

  it("answers 502 when DNS fails for the link or for the page image", async () => {
    const from = await serve(html('<meta property="og:image" content="http://down.test/a.jpg">'));
    const withDnsDown = createImageResolver({
      resolve: async (host) => {
        if (host === "down.test") throw new DnsFailure("down.test: ESERVFAIL");
        return fakeResolve(host);
      },
      isPublic: (address) => address === SITE || isPublicAddress(address),
    });
    for (const url of ["http://down.test/", `http://site.test:${from}/`]) {
      expect(await withDnsDown(url)).toEqual({
        status: 502,
        body: { error: "failed to fetch url" },
      });
    }
  });

  it("answers 502 with no error detail when the address check throws", async () => {
    const throwing = createImageResolver({
      resolve: fakeResolve,
      isPublic: (address) => {
        if (address === "odd") throw new Error("odd address");
        return address === SITE;
      },
    });
    expect(await throwing(`http://odd.test:${port}/`)).toEqual({
      status: 502,
      body: { error: "failed to fetch url" },
    });
  });

  it("stops the page image check at the timeout", async () => {
    const from = await serve(html('<meta property="og:image" content="http://slow.test/a.jpg">'));
    const slow = createImageResolver({
      resolve: (host) => (host === "slow.test" ? new Promise(() => {}) : fakeResolve(host)),
      isPublic: (address) => address === SITE,
      timeoutMs: 300,
    });
    const started = Date.now();
    expect(await slow(`http://site.test:${from}/`)).toEqual({
      status: 502,
      body: { error: "failed to fetch url" },
    });
    expect(Date.now() - started).toBeLessThan(2000);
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

  it.each([
    [1024 * 1024 - 100, 200],
    [1024 * 1024, 404],
  ])("reads a page only up to 1 MB (tag after %i bytes)", async (offset, status) => {
    const from = await serve(
      html(`${"x".repeat(offset)}<meta property="og:image" content="/late.jpg">`),
    );
    expect((await resolveImage(`http://site.test:${from}/`)).status).toBe(status);
  });

  it("stops reading a long page", async () => {
    let sent = 0;
    let closed = false;
    const from = await serve((_, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.on("close", () => (closed = true));
      const chunk = "x".repeat(64 * 1024);
      const write = () => {
        while (!closed && sent < 64 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once("drain", write);
        }
        res.end();
      };
      write();
    });
    expect((await resolveImage(`http://site.test:${from}/`)).status).toBe(404);
    await expect.poll(() => closed).toBe(true);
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

describe("resolveWith", () => {
  type Answer = [string | null, string[]];
  const queries = (v4: Answer, v6: Answer) =>
    ({
      resolve4: (_: string, done: (error: unknown, addresses: string[]) => void) =>
        done(v4[0] ? Object.assign(new Error(v4[0]), { code: v4[0] }) : null, v4[1]),
      resolve6: (_: string, done: (error: unknown, addresses: string[]) => void) =>
        done(v6[0] ? Object.assign(new Error(v6[0]), { code: v6[0] }) : null, v6[1]),
    }) as unknown as DnsQueries;

  it("merges the A and AAAA answers with their families", async () => {
    const resolve = resolveWith(queries([null, ["192.0.2.1"]], [null, ["2001:db8::1"]]));
    expect(await resolve("a.test")).toEqual([
      { address: "192.0.2.1", family: 4 },
      { address: "2001:db8::1", family: 6 },
    ]);
  });

  it.each([
    [[null, ["192.0.2.1"]], ["ENODATA", []], [{ address: "192.0.2.1", family: 4 }]],
    [["ENODATA", []], [null, ["2001:db8::1"]], [{ address: "2001:db8::1", family: 6 }]],
  ] as [Answer, Answer, unknown][])(
    "returns one family when the other has no data (%#)",
    async (v4, v6, expected) => {
      expect(await resolveWith(queries(v4, v6))("a.test")).toEqual(expected);
    },
  );

  it.each([
    [
      ["ENOTFOUND", []],
      ["ENOTFOUND", []],
    ],
    [
      ["ENODATA", []],
      [null, []],
    ],
  ] as [Answer, Answer][])("rejects a host with no address (%#)", async (v4, v6) => {
    const error = await resolveWith(queries(v4, v6))("a.test").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DnsFailure);
  });

  it.each([
    [
      ["ETIMEOUT", []],
      [null, ["2001:db8::1"]],
    ],
    [
      [null, ["192.0.2.1"]],
      ["ESERVFAIL", []],
    ],
    [
      ["ECONNREFUSED", []],
      ["ECONNREFUSED", []],
    ],
  ] as [Answer, Answer][])("rejects with DnsFailure when a query fails (%#)", async (v4, v6) => {
    await expect(resolveWith(queries(v4, v6))("a.test")).rejects.toBeInstanceOf(DnsFailure);
  });
});

describe("createImageResolver with the system resolver", () => {
  it("refuses an IP address without DNS", async () => {
    expect(await createImageResolver({ timeoutMs: 2000 })("http://127.0.0.1:9/")).toEqual({
      status: 400,
      body: { error: "url points to a disallowed destination" },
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
