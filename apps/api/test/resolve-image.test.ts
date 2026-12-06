import { Resolver } from "node:dns";
import { createSocket } from "node:dgram";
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
    [
      '<meta property="og:image" content="/x&#00000047;&#x00000041;&#99999999999999999999;.jpg">',
      "/x/A\ufffd.jpg",
    ],
    ['<meta property="og:image" content="/y.jpg?a=1&amp b=2&#150;">', "/y.jpg?a=1& b=2\u0096"],
    [
      '<meta property="og:image" content="/y2.jpg?a=1&amp&b=&lt&#47x&ampx&amp=&apos">',
      "/y2.jpg?a=1&&b=<\u002fx&ampx&amp=&apos",
    ],
    [
      '<!-- <meta property="og:image" content="/old.jpg"> --><meta property="og:image" content="/z1.jpg">',
      "/z1.jpg",
    ],
    ['<!-- <meta content="x --><meta property="og:image" content="/z2.jpg">', "/z2.jpg"],
    [
      `<script>var s = '<meta property="og:image" content="/old.jpg">';</script><meta property="og:image" content="/z3.jpg">`,
      "/z3.jpg",
    ],
    [
      `<SCRIPT type="text/javascript">a = "</SCRIPT><meta property="og:image" content="/z4.jpg">`,
      "/z4.jpg",
    ],
    [
      '<style>a::after { content: "<meta" }</style><meta property="og:image" content="/z5.jpg">',
      "/z5.jpg",
    ],
    [
      '<title>"<meta property=og:image content=/old.jpg></title><meta property="og:image" content="/z6.jpg">',
      "/z6.jpg",
    ],
    ['<textarea>"</textarea><meta property="og:image" content="/z7.jpg">', "/z7.jpg"],
    ['<scripts><meta property="og:image" content="/z8.jpg">', "/z8.jpg"],
    [`<img alt="<title x='"><meta property="og:image" content="/z10.jpg">`, "/z10.jpg"],
    [
      '<script>x="<meta property=og:image content=/old.jpg>"</script ><meta property="og:image" content="/z17.jpg">',
      "/z17.jpg",
    ],
    [
      '<script>x="<meta property=og:image content=/old.jpg>"</script/><meta property="og:image" content="/z18.jpg">',
      "/z18.jpg",
    ],
    [
      '<script>x="<meta property=og:image content=/old.jpg>"</script\n><meta property="og:image" content="/z19.jpg">',
      "/z19.jpg",
    ],
    [
      '<a title="<style "></a><meta property="og:image" content="/z11.jpg"><style>a {}</style>',
      "/z11.jpg",
    ],
    [`<meta property="og:image" content="/z20.jpg"><script x='`, "/z20.jpg"],
    [
      '<noscript><meta property="og:image" content="/z21.jpg"></noscript><meta property="og:image" content="/later.jpg">',
      "/z21.jpg",
    ],
    [
      '<xmp><meta property="og:image" content="/old.jpg"></xmp><meta property="og:image" content="/r1.jpg">',
      "/r1.jpg",
    ],
    [
      '<iframe><meta property="og:image" content="/old.jpg"></iframe><meta property="og:image" content="/r2.jpg">',
      "/r2.jpg",
    ],
    [
      '<noembed><meta property="og:image" content="/old.jpg"></noembed><meta property="og:image" content="/r3.jpg">',
      "/r3.jpg",
    ],
    [
      '<noframes><meta property="og:image" content="/old.jpg"></noframes><meta property="og:image" content="/r4.jpg">',
      "/r4.jpg",
    ],
    ['<a></a title="<title>"><meta property="og:image" content="/e1.jpg">', "/e1.jpg"],
    [`</script x='<title>'><meta property="og:image" content="/e2.jpg">`, "/e2.jpg"],
    [
      '<!DOCTYPE html><?xml version="1.0"?></><meta property="og:image" content="/b1.jpg">',
      "/b1.jpg",
    ],
    [
      '<! <meta property="og:image" content="/old.jpg"><meta property="og:image" content="/b2.jpg">',
      "/b2.jpg",
    ],
    [
      '<? <meta property="og:image" content="/old.jpg"><meta property="og:image" content="/b3.jpg">',
      "/b3.jpg",
    ],
    [
      '</ <meta property="og:image" content="/old.jpg"><meta property="og:image" content="/b4.jpg">',
      "/b4.jpg",
    ],
    ['<p>a<b>c</b> d < e</p><meta property="og:image" content="/z22.jpg">', "/z22.jpg"],
    ['<a title="<title>"></a><meta property="og:image" content="/z12.jpg">', "/z12.jpg"],
    ['<!--><meta property="og:image" content="/z13.jpg"><!-- x -->', "/z13.jpg"],
    ['<!---><meta property="og:image" content="/z14.jpg"><!-- x -->', "/z14.jpg"],
    [
      '<!-- <meta property="og:image" content="/old.jpg"> --!><meta property="og:image" content="/z15.jpg">',
      "/z15.jpg",
    ],
    [
      `<script>x = "</scripts><meta property='og:image' content='/old.jpg'>";</script><meta property="og:image" content="/z16.jpg">`,
      "/z16.jpg",
    ],
    [
      `<script data-x="</script>"><meta property="og:image" content="/old.jpg"></script><meta property="og:image" content="/z9.jpg">`,
      "/z9.jpg",
    ],
    ['<meta name="og:image" content="/k1.jpg">', "/k1.jpg"],
    ['<meta property="twitter:image" content="/k2.jpg">', "/k2.jpg"],
    [
      '<meta property="og:image" content="http://a/k3.jpg"><meta property="og:image:secure_url" content="https://a/k3.jpg">',
      "https://a/k3.jpg",
    ],
    [
      '<meta property="og:image" content="/old.jpg"><meta property="og:image:url" content="/k4.jpg">',
      "/k4.jpg",
    ],
    [
      '<meta name="twitter:image" content="/old.jpg"><meta name="twitter:image:src" content="/k5.jpg">',
      "/k5.jpg",
    ],
    [
      '<meta name="twitter:image" content="/old.jpg"><meta name="og:image" content="/k6.jpg">',
      "/k6.jpg",
    ],
    [
      '<meta property="og:image:type" content="image/png"><meta property="og:image" content="" ><meta name="OG:IMAGE" content="/k7.jpg">',
      "/k7.jpg",
    ],
    [
      '<meta name="twitter:image" content="/5.jpg"><meta name="twitter:image:src" content="/4.jpg"><meta property="og:image" content="/3.jpg"><meta property="og:image:url" content="/2.jpg"><meta property="og:image:secure_url" content="/1.jpg">',
      "/1.jpg",
    ],
    [
      '<meta name="twitter:image" content="/5.jpg"><meta name="twitter:image:src" content="/4.jpg"><meta property="og:image" content="/3.jpg"><meta property="og:image:url" content="/2.jpg">',
      "/2.jpg",
    ],
    [
      '<meta name="twitter:image" content="/5.jpg"><meta name="twitter:image:src" content="/4.jpg"><meta property="og:image" content="/3.jpg">',
      "/3.jpg",
    ],
    [
      '<meta property="og:image:secure_url" content="  "><meta name="twitter:image" content="/k8.jpg">',
      "/k8.jpg",
    ],
    ['<meta property="og:image" content="  /k9.jpg ">', "/k9.jpg"],
    [
      '<meta property="og:image" content="&#32;&#x9"><meta name="twitter:image" content="/k10.jpg">',
      "/k10.jpg",
    ],
    ['<meta property="og:image" content="\u00a0/k11.jpg">', "\u00a0/k11.jpg"],
    [
      '<meta property="og:image" content="/k12.jpg?a=&#x26/b=&quot&gt&AMP&QUOT&LT&GT/&amp">',
      '/k12.jpg?a=&/b=">&"<>/&',
    ],
    ['<meta property="og:image" content="/k13.jpg?&aposx&apos">', "/k13.jpg?&aposx&apos"],
    ['<meta property="og:image" content="&#32;/k14.jpg&#10;&#x1;">', "/k14.jpg"],
    [
      '<meta property="og:image" content="&#1;&#x0B;"><meta name="twitter:image" content="/k15.jpg">',
      "/k15.jpg",
    ],
    ['<meta property="og&#58;image" content="/k16.jpg">', "/k16.jpg"],
    ['<meta property="og:image" content="&#1;/k17.jpg">', "/k17.jpg"],
    ['<meta name="twitter&#x3a;image" content="/k18.jpg">', "/k18.jpg"],
    ['<meta property="OG&#58;IMAGE" content="/k19.jpg">', "/k19.jpg"],
    [
      '<meta property="og&#58;title" content="/no.jpg"><meta name="og&#58;image" content="/k20.jpg">',
      "/k20.jpg",
    ],
    ['<meta property="og:title og:image" content="/k21.jpg">', "/k21.jpg"],
    ['<meta property=" og:image\t" content="/k22.jpg">', "/k22.jpg"],
    [
      '<meta property="og:imagery" content="/no.jpg"><meta property="x og:image" content="/k23.jpg">',
      "/k23.jpg",
    ],
    [
      '<meta name="twitter:title og:image" content="/no.jpg"><meta name="twitter:image" content="/k24.jpg">',
      "/k24.jpg",
    ],
    ['<meta property="og:title&#32;og:image" content="/k25.jpg">', "/k25.jpg"],
    ['<meta property="og:title" name="og:image" content="/k26.jpg">', "/k26.jpg"],
    [
      '<meta property=" " content="/no.jpg"><meta property="og:image" content="/k27.jpg">',
      "/k27.jpg",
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
    `<meta property="og:image" content="&#${"1".repeat(1024 * 1024)}">`,
    `<meta property="og:image" content="&#x${"a".repeat(1024 * 1024)}">`,
    `<meta property="og:image" content="${megabyteOf("&#1")}">`,
    megabyteOf("<!--"),
    megabyteOf("<script>"),
    megabyteOf("<script></script>"),
    megabyteOf("<title><meta "),
    megabyteOf('<a title="<title>">'),
    megabyteOf("<a "),
    megabyteOf("<a>"),
    megabyteOf('<a b="x">'),
    `<meta property="og:image" content="x${" ".repeat(1024 * 1024)}x">`,
    `<meta property="og:image" content="x${"&#32;".repeat(200_000)}x">`,
    megabyteOf("</a "),
    megabyteOf("</a>"),
    megabyteOf("</a b='"),
    megabyteOf("<!"),
    megabyteOf("<?"),
    megabyteOf("</"),
    `<meta property="og:image" content="${megabyteOf("&amp&#1")}">`,
    megabyteOf("<!-- <script> <style> "),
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
    `<title x='><script>x="<meta property=og:image content=/old.jpg>"</script><meta property=og:image content=/new.jpg>`,
    '<!-- <meta property="og:image" content="/a.jpg">',
    '<script><meta property="og:image" content="/a.jpg">',
    `<title>a<title x='><meta property=og:image content=/a.jpg>`,
    '<plaintext><meta property="og:image" content="/a.jpg">',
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

  it.each(["Image/JPEG", "IMAGE/PNG; charset=binary"])(
    "answers the link for a response with Content-Type %s",
    async (type) => {
      const from = await serve((_, res) => {
        res.writeHead(200, { "Content-Type": type });
        res.end();
      });
      expect(await resolveImage(`http://site.test:${from}/a.jpg`)).toEqual({
        status: 200,
        body: { resolved_url: `http://site.test:${from}/a.jpg` },
      });
    },
  );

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

  it.each(["link", "page image"])(
    "aborts the DNS lookup of the %s host at the timeout",
    async (which) => {
      const from = await serve(html('<meta property="og:image" content="http://slow.test/a.jpg">'));
      const signals: AbortSignal[] = [];
      const recording = createImageResolver({
        resolve: (host, signal) => {
          if (host !== "slow.test") return fakeResolve(host);
          if (signal) signals.push(signal);
          return new Promise(() => {});
        },
        isPublic: (address) => address === SITE,
        timeoutMs: 300,
      });
      const url = which === "link" ? "http://slow.test/" : `http://site.test:${from}/`;
      expect(await recording(url)).toEqual({ status: 502, body: { error: "failed to fetch url" } });
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(true);
    },
  );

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
  const queries = (v4: Answer, v6: Answer, cancels = { count: 0 }) =>
    ({
      resolve4: (_: string, done: (error: unknown, addresses: string[]) => void) => {
        if (v4[0] === "THROW") throw new TypeError("channel destroyed");
        done(v4[0] ? Object.assign(new Error(v4[0]), { code: v4[0] }) : null, v4[1]);
      },
      resolve6: (_: string, done: (error: unknown, addresses: string[]) => void) =>
        done(v6[0] ? Object.assign(new Error(v6[0]), { code: v6[0] }) : null, v6[1]),
      cancel: () => cancels.count++,
    }) as unknown as DnsQueries;

  it("does not cancel the queries after the lookup ends", async () => {
    const cancels = { count: 0 };
    const controller = new AbortController();
    await resolveWith(queries([null, ["192.0.2.1"]], [null, []], cancels))(
      "a.test",
      controller.signal,
    );
    controller.abort();
    expect(cancels.count).toBe(0);
  });

  it("cancels the queries when the signal aborts", async () => {
    const cancels = { count: 0 };
    const controller = new AbortController();
    const pending = {
      resolve4: () => {},
      resolve6: () => {},
      cancel: () => cancels.count++,
    } as unknown as DnsQueries;
    const lookup = resolveWith(pending)("a.test", controller.signal);
    controller.abort();
    await expect(lookup).rejects.toBeInstanceOf(DnsFailure);
    expect(cancels.count).toBe(1);
  });

  it("rejects with DnsFailure when a query throws", async () => {
    const throwing = {
      resolve4: () => {
        throw new TypeError("channel destroyed");
      },
      resolve6: (_: string, done: (error: unknown, addresses: string[]) => void) =>
        done(Object.assign(new Error("ENODATA"), { code: "ENODATA" }), []),
      cancel: () => {},
    } as unknown as DnsQueries;
    await expect(resolveWith(throwing)("a.test")).rejects.toBeInstanceOf(DnsFailure);
  });

  it("rejects with DnsFailure at once on abort, also when cancel throws", async () => {
    const controller = new AbortController();
    const broken = {
      resolve4: () => {},
      resolve6: () => {},
      cancel: () => {
        throw new Error("channel destroyed");
      },
    } as unknown as DnsQueries;
    const uncaught: unknown[] = [];
    const record = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", record);
    const lookup = resolveWith(broken)("a.test", controller.signal);
    controller.abort();
    await expect(lookup).rejects.toBeInstanceOf(DnsFailure);
    await new Promise((done) => setImmediate(done));
    process.off("uncaughtException", record);
    expect(uncaught).toEqual([]);
  });

  it("rejects with DnsFailure when the signal has already aborted", async () => {
    await expect(
      resolveWith(queries([null, ["192.0.2.1"]], [null, []]))("a.test", AbortSignal.abort()),
    ).rejects.toBeInstanceOf(DnsFailure);
  });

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
    [["ETIMEOUT", []], [null, ["2001:db8::1"]], [{ address: "2001:db8::1", family: 6 }]],
    [[null, ["192.0.2.1"]], ["ESERVFAIL", []], [{ address: "192.0.2.1", family: 4 }]],
    [["THROW", []], [null, ["2001:db8::1"]], [{ address: "2001:db8::1", family: 6 }]],
  ] as [Answer, Answer, unknown][])(
    "returns the family that answered (%#)",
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
    [
      ["EBADNAME", []],
      ["EBADNAME", []],
    ],
  ] as [Answer, Answer][])("rejects a host with no address (%#)", async (v4, v6) => {
    const error = await resolveWith(queries(v4, v6))("a.test").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DnsFailure);
  });

  it.each([
    [
      ["ETIMEOUT", []],
      ["ENODATA", []],
    ],
    [
      ["ENOTFOUND", []],
      ["ESERVFAIL", []],
    ],
    [
      ["ECONNREFUSED", []],
      ["ECONNREFUSED", []],
    ],
    [
      ["EREFUSED", []],
      ["EREFUSED", []],
    ],
    [
      ["EBADRESP", []],
      ["EOF", []],
    ],
  ] as [Answer, Answer][])(
    "rejects with DnsFailure when no address came back and a server failed (%#)",
    async (v4, v6) => {
      await expect(resolveWith(queries(v4, v6))("a.test")).rejects.toBeInstanceOf(DnsFailure);
    },
  );
});

describe("resolveWith over a real dns.Resolver", () => {
  const RCODES: Record<string, number> = { "missing.test": 3, "broken.test": 2 };
  const RECORDS: Record<string, Record<number, number[]>> = {
    "both.test": {
      1: [192, 0, 2, 7],
      28: [0x20, 0x01, 0x0d, 0xb8, ...Array<number>(11).fill(0), 7],
    },
    "v4only.test": { 1: [192, 0, 2, 8] },
  };
  const dns = createSocket("udp4");
  let server = "";

  beforeAll(async () => {
    dns.on("message", (query, from) => {
      let at = 12;
      const labels: string[] = [];
      while (query[at] !== 0) {
        labels.push(query.subarray(at + 1, at + 1 + query[at]).toString());
        at += query[at] + 1;
      }
      const name = labels.join(".").toLowerCase();
      if (name === "silent.test") return;
      const type = query.readUInt16BE(at + 1);
      const question = query.subarray(12, at + 5);
      const data = RECORDS[name]?.[type];
      const header = Buffer.alloc(12);
      query.copy(header, 0, 0, 2);
      header.writeUInt16BE(0x8180 | (RCODES[name] ?? 0), 2);
      header.writeUInt16BE(1, 4);
      header.writeUInt16BE(data ? 1 : 0, 6);
      const record = data
        ? Buffer.concat([
            Buffer.from([0xc0, 0x0c, 0, type, 0, 1, 0, 0, 0, 60, 0, data.length]),
            Buffer.from(data),
          ])
        : Buffer.alloc(0);
      dns.send(Buffer.concat([header, question, record]), from.port, from.address);
    });
    await new Promise<void>((done) => dns.bind(0, "127.0.0.1", done));
    server = `127.0.0.1:${dns.address().port}`;
  });
  afterAll(() => dns.close());

  const resolveLocal = (timeout = 200) => {
    const resolver = new Resolver({ timeout, tries: 1 });
    resolver.setServers([server]);
    return resolveWith(resolver);
  };

  it("returns the A and AAAA records with their families", async () => {
    expect(await resolveLocal()("both.test")).toEqual([
      { address: "192.0.2.7", family: 4 },
      { address: "2001:db8::7", family: 6 },
    ]);
  });

  it("returns the A record of a host with no AAAA record", async () => {
    expect(await resolveLocal()("v4only.test")).toEqual([{ address: "192.0.2.8", family: 4 }]);
  });

  it.each(["missing.test", "a..b.test", `${"x".repeat(70)}.test`])(
    "rejects %s as a host with no address",
    async (host) => {
      const error = await resolveLocal()(host).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DnsFailure);
    },
  );

  it.each(["broken.test", "silent.test"])("rejects %s with DnsFailure", async (host) => {
    await expect(resolveLocal()(host)).rejects.toBeInstanceOf(DnsFailure);
  });

  it("cancels a query that waits 10 seconds when the signal aborts", async () => {
    const started = performance.now();
    const controller = new AbortController();
    const lookup = resolveLocal(10_000)("silent.test", controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(lookup).rejects.toBeInstanceOf(DnsFailure);
    expect(performance.now() - started).toBeLessThan(5000);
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
