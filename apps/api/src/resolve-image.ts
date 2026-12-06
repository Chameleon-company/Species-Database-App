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

/** `work`, or a rejection with the reason of `signal` once it aborts. */
const until = <T>(signal: AbortSignal, work: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
    work.then(resolve, reject);
  });

const FAMILIES: Record<string, number> = { IPv4: 4, IPv6: 6 };

/** `url` without its user name and password. */
function withoutCredentials(url: URL) {
  const copy = new URL(url);
  copy.username = "";
  copy.password = "";
  return copy;
}

const hostOf = (url: URL) => url.hostname.replace(/^\[(.*)\]$/, "$1");

const isWebUrl = (url: URL) => url.protocol === "http:" || url.protocol === "https:";

/**
 * The text of each `<meta>` tag of `html`, from after `<` up to the first `>`, in O(n) time.
 * A `<meta` inside a tag belongs to that tag.
 */
function metaTags(html: string) {
  const tags: string[] = [];
  const opening = /<meta(?=[\s/>])/gi;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    const close = html.indexOf(">", match.index);
    if (close === -1) break;
    tags.push(html.slice(match.index + 1, close));
    opening.lastIndex = close + 1;
  }
  return tags;
}

/** The first non-empty quoted value of the attribute `name` in `tag`, or `null`, in O(n) time. */
function quotedValue(tag: string, name: string) {
  const attribute = new RegExp(`(?<=[\\s"'/])${name}=`, "gi");
  const unclosed = new Set<string>();
  for (let match = attribute.exec(tag); match; match = attribute.exec(tag)) {
    const start = attribute.lastIndex;
    const quote = tag[start];
    if ((quote !== '"' && quote !== "'") || unclosed.has(quote)) continue;
    const end = tag.indexOf(quote, start + 1);
    if (end === -1) unclosed.add(quote);
    else if (end > start + 1) return tag.slice(start + 1, end);
    else attribute.lastIndex = end + 1;
  }
  return null;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

const decodeCodePoint = (whole: string, codePoint: number) =>
  codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : whole;

/** `text` with the five named XML entities and decimal and hex character references decoded. */
const decodeEntities = (text: string) =>
  text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));/gi,
    (whole, decimal?: string, hex?: string, name?: string) =>
      decimal
        ? decodeCodePoint(whole, Number(decimal))
        : hex
          ? decodeCodePoint(whole, parseInt(hex, 16))
          : NAMED_ENTITIES[(name ?? "").toLowerCase()],
  );

/**
 * The `content` of the first `<meta property="og:image">`, else of the first
 * `<meta name="twitter:image">`, with character references decoded, or `null`. Attribute names and
 * the `property` and `name` values match without case. Runs in O(n) time.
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
        return decodeEntities(content);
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
 * checked again, and at most 5 requests are made. Each request has `timeoutMs`, from the request
 * to the check of the page image. A user name and password in a URL are dropped. A response with
 * a status of 400 or more is a failed fetch. A page is read up to 1 MB. The image URL found in a
 * page must pass the same address check. Error bodies are fixed strings.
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
    const refuse = (error: Error) => (options.all ? callback(error, []) : callback(error, ""));
    const family =
      typeof options.family === "string" ? FAMILIES[options.family] : options.family || 0;
    publicAddresses(host).then((checked) => {
      const addresses = checked?.filter((address) => !family || address.family === family);
      if (!checked) refuse(new DisallowedAddress(host));
      else if (!addresses?.length) refuse(new Error(`${host} has no IPv${family} address`));
      else if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    }, refuse);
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

  async function answer(response: IncomingMessage, url: URL, signal: AbortSignal): Promise<Reply> {
    if ((response.statusCode ?? 0) >= 400) {
      response.destroy();
      return failure(502, "failed to fetch url");
    }
    if ((response.headers["content-type"] ?? "").startsWith("image/")) {
      response.destroy();
      return { status: 200, body: { resolved_url: url.href } };
    }
    const found = extractPageImage(await readPage(response));
    if (!found) return failure(404, "could not find an image on this page");
    const image = URL.parse(found, url.href);
    if (!image || !(await until(signal, isPublicUrl(image))))
      return failure(400, "extracted image url points to a disallowed destination");
    return { status: 200, body: { resolved_url: withoutCredentials(image).href } };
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
      url = withoutCredentials(url);
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const response = await get(url, signal);
        if (!REDIRECTS.includes(response.statusCode ?? 0))
          return await answer(response, url, signal);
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
