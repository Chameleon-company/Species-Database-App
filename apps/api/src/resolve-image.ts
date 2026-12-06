import { lookup as systemLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { failure, type Reply } from "./json.ts";

const MAX_REQUESTS = 5;
const TIMEOUT_MS = 6000;
const MAX_PAGE_BYTES = 1024 * 1024;
const USER_AGENT = "Mozilla/5.0 (compatible; SpeciesDBBot/1.0)";
const REDIRECTS = [301, 302, 303, 307, 308];

const BLOCKED_IPV4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const BLOCKED_IPV6: [string, number][] = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
];

const blocked = new BlockList();
for (const [network, prefix] of BLOCKED_IPV4) blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of BLOCKED_IPV6) blocked.addSubnet(network, prefix, "ipv6");

const globalUnicast = new BlockList();
globalUnicast.addSubnet("2000::", 3, "ipv6");

/**
 * True for an address that is globally reachable: an IPv4 address outside the IANA
 * special-purpose blocks, multicast and 240.0.0.0/4, or an IPv6 address in 2000::/3 outside
 * 2001::/23, 2001:db8::/32, 2002::/16 and 3fff::/20. False for anything else, including text
 * that is not an address.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) return globalUnicast.check(address, "ipv6") && !blocked.check(address, "ipv6");
  return false;
}

/** Every address of `host`, as `dns.lookup` with `all: true` gives them. */
export type Resolve = (host: string) => Promise<LookupAddress[]>;

const systemResolve: Resolve = (host) =>
  new Promise((resolve, reject) =>
    systemLookup(host, { all: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

class DisallowedAddress extends Error {}

const hostOf = (url: URL) => url.hostname.replace(/^\[(.*)\]$/, "$1");

const isWebUrl = (url: URL) => url.protocol === "http:" || url.protocol === "https:";

const MAX_TAG_LENGTH = 2048;

/** The `<meta ...>` tags of `html` up to 2 KB long, without `<` and `>`, in O(n) time. */
function metaTags(html: string) {
  const tags: string[] = [];
  const opening = /<meta/gi;
  let close = -1;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    if (close < match.index) close = html.indexOf(">", match.index);
    if (close === -1) break;
    if (close - match.index <= MAX_TAG_LENGTH) tags.push(html.slice(match.index + 1, close));
  }
  return tags;
}

/** The first non-empty `name="..."` or `name='...'` value of `tag`, up to the first quote. */
function quotedValue(tag: string, name: string) {
  const attribute = new RegExp(`${name}=`, "gi");
  for (let match = attribute.exec(tag); match; match = attribute.exec(tag)) {
    const start = attribute.lastIndex;
    if (tag[start] !== '"' && tag[start] !== "'") continue;
    let end = start + 1;
    while (end < tag.length && tag[end] !== '"' && tag[end] !== "'") end++;
    if (end < tag.length && end > start + 1) return tag.slice(start + 1, end);
  }
  return null;
}

/**
 * The `content` of the first `<meta property="og:image">`, else of the first
 * `<meta name="twitter:image">`, with `&amp;` decoded, or `null`. Matches without case, and reads
 * only tags up to 2 KB long. Runs in O(n) time.
 */
export function extractPageImage(html: string): string | null {
  const tags = metaTags(html);
  for (const [attribute, value] of [
    ["property", "og:image"],
    ["name", "twitter:image"],
  ]) {
    for (const tag of tags) {
      const content = quotedValue(tag, "content");
      if (content && quotedValue(tag, attribute)?.toLowerCase() === value)
        return content.replaceAll("&amp;", "&");
    }
  }
  return null;
}

async function readPage(response: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_PAGE_BYTES) break;
  }
  return Buffer.concat(chunks).subarray(0, MAX_PAGE_BYTES).toString("utf8");
}

/**
 * The `GET /api/resolve-image` handler: the URL of the image at `target`, or of the og:image or
 * twitter:image of the page at `target`.
 *
 * Only http and https URLs are fetched, and only from hosts whose every address passes
 * `isPublic`. The socket connects to the same addresses that were checked. Each redirect is
 * checked again, and at most 5 requests are made. Each request has `timeoutMs`, body included.
 * A page is read up to 1 MB. The image URL found in a page must pass the same address check.
 * Error bodies are fixed strings.
 */
export function createImageResolver({
  resolve = systemResolve,
  isPublic = isPublicAddress,
  timeoutMs = TIMEOUT_MS,
}: { resolve?: Resolve; isPublic?: (address: string) => boolean; timeoutMs?: number } = {}) {
  async function publicAddresses(host: string) {
    const family = isIP(host);
    if (family) return isPublic(host) ? [{ address: host, family }] : null;
    const addresses = await resolve(host).catch(() => []);
    return addresses.length > 0 && addresses.every(({ address }) => isPublic(address))
      ? addresses
      : null;
  }

  const lookup: LookupFunction = (host, options, callback) => {
    void publicAddresses(host).then((addresses) => {
      if (!addresses) callback(new DisallowedAddress(host), "");
      else if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };

  const isPublicLiteral = (url: URL) =>
    isWebUrl(url) && (!isIP(hostOf(url)) || isPublic(hostOf(url)));

  const get = (url: URL, signal: AbortSignal) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      if (!isPublicLiteral(url)) {
        reject(new DisallowedAddress(url.hostname));
        return;
      }
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      send(url, { agent: false, lookup, signal, headers: { "User-Agent": USER_AGENT } }, resolve)
        .on("error", reject)
        .end();
    });

  const isPublicUrl = async (url: URL) =>
    isWebUrl(url) && (await publicAddresses(hostOf(url))) !== null;

  async function answer(response: IncomingMessage, url: URL): Promise<Reply> {
    if ((response.headers["content-type"] ?? "").startsWith("image/")) {
      response.destroy();
      return { status: 200, body: { resolved_url: url.href } };
    }
    const found = extractPageImage(await readPage(response));
    if (!found) return failure(404, "could not find an image on this page");
    const image = URL.parse(found, url.href);
    if (!image || !(await isPublicUrl(image)))
      return failure(400, "extracted image url points to a disallowed destination");
    return { status: 200, body: { resolved_url: image.href } };
  }

  return async function resolveImage(target: string | undefined): Promise<Reply> {
    if (!target) return failure(400, "url query param required");
    let url = URL.parse(target);
    for (let request = 1; request <= MAX_REQUESTS; request++) {
      const refusal =
        request === 1
          ? "url points to a disallowed destination"
          : "redirect points to a disallowed destination";
      if (!url) return failure(400, refusal);
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const response = await get(url, signal);
        if (!REDIRECTS.includes(response.statusCode ?? 0)) return await answer(response, url);
        response.destroy();
        const location = response.headers.location;
        if (!location) return failure(502, "redirect with no location");
        url = URL.parse(location, url.href);
      } catch (error) {
        if (error instanceof DisallowedAddress) return failure(400, refusal);
        return failure(502, "failed to fetch url");
      }
    }
    return failure(502, "too many redirects");
  };
}

export type ImageResolver = ReturnType<typeof createImageResolver>;
