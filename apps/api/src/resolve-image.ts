import { Resolver, type LookupAddress } from "node:dns";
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

/**
 * Every address of `host`, as `dns.lookup` with `all: true` gives them. May stop its queries when
 * `signal` aborts.
 */
export type Resolve = (host: string, signal?: AbortSignal) => Promise<LookupAddress[]>;

/** No address came back, and a DNS server failed or did not answer. */
export class DnsFailure extends Error {}

class DisallowedAddress extends Error {}

/** The A and AAAA queries of a `dns.Resolver`, and its `cancel`. */
export type DnsQueries = Pick<Resolver, "resolve4" | "resolve6" | "cancel">;

const NO_ADDRESS = new Set(["ENOTFOUND", "ENODATA", "EBADNAME"]);

type Answer = { addresses: LookupAddress[]; failed: boolean };

const query = (queries: DnsQueries, family: 4 | 6, host: string) =>
  new Promise<Answer>((resolve) => {
    const answer = (error: NodeJS.ErrnoException | null, addresses: string[]) =>
      resolve(
        error
          ? { addresses: [], failed: !NO_ADDRESS.has(error.code ?? "") }
          : { addresses: addresses.map((address) => ({ address, family })), failed: false },
      );
    try {
      if (family === 4) queries.resolve4(host, answer);
      else queries.resolve6(host, answer);
    } catch {
      resolve({ addresses: [], failed: true });
    }
  });

/**
 * A `Resolve` over the A and AAAA queries of `queries`. Returns the addresses of each family that
 * answered. With no address, it rejects as follows. A plain `Error` when each query gave
 * ENOTFOUND, ENODATA, EBADNAME or no record. `DnsFailure` for any other error or a throw.
 * `DnsFailure` at once when `signal` aborts, and calls `queries.cancel()`. Use `queries` for one
 * call only.
 */
export const resolveWith =
  (queries: DnsQueries): Resolve =>
  async (host, signal) => {
    if (signal?.aborted) throw new DnsFailure(`${host}: aborted`);
    const answers = await new Promise<Answer[]>((resolve, reject) => {
      const abort = () => {
        reject(new DnsFailure(`${host}: aborted`));
        try {
          queries.cancel();
        } catch {
          return;
        }
      };
      signal?.addEventListener("abort", abort, { once: true });
      void Promise.all([query(queries, 4, host), query(queries, 6, host)])
        .then(resolve)
        .finally(() => signal?.removeEventListener("abort", abort));
    });
    const addresses = answers.flatMap((answer) => answer.addresses);
    if (addresses.length > 0) return addresses;
    if (answers.some((answer) => answer.failed)) throw new DnsFailure(`${host}: DNS failed`);
    throw new Error(`${host} has no address`);
  };

const DNS_TIMEOUT_MS = 2000;
const DNS_TRIES = 2;

/**
 * `resolveWith` over a new `dns.Resolver` with the name servers of the system at the time of the
 * call. Queries run outside the libuv thread pool, and do not read `/etc/hosts`.
 */
const systemResolve: Resolve = (host, signal) =>
  resolveWith(new Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES }))(host, signal);

/**
 * The result of `work()`, or a rejection with the reason of `signal` once it aborts. Does not call
 * `work` when `signal` has already aborted.
 */
const until = <T>(signal: AbortSignal, work: () => Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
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

const isSpace = (character: string) =>
  character === " " ||
  character === "\t" ||
  character === "\n" ||
  character === "\r" ||
  character === "\f";

const endsName = (character: string) =>
  isSpace(character) || character === "/" || character === ">" || character === "=";

/**
 * The attributes of the tag that starts at `start`, after its name, and the index of the `>`
 * that ends it, or -1 when the tag does not end. A `>` inside a quoted value does not end the
 * tag. Names are lower case, and the first of two equal names wins, as in HTML.
 */
function readAttributes(html: string, start: number) {
  const attributes = new Map<string, string>();
  let at = start;
  while (at < html.length) {
    if (html[at] === ">") return { attributes, end: at };
    if (isSpace(html[at]) || html[at] === "/") {
      at++;
      continue;
    }
    let nameEnd = at + 1;
    while (nameEnd < html.length && !endsName(html[nameEnd])) nameEnd++;
    const name = html.slice(at, nameEnd).toLowerCase();
    at = nameEnd;
    while (at < html.length && isSpace(html[at])) at++;
    let value = "";
    if (html[at] === "=") {
      at++;
      while (at < html.length && isSpace(html[at])) at++;
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        if (close === -1) break;
        value = html.slice(at + 1, close);
        at = close + 1;
      } else {
        const valueStart = at;
        while (at < html.length && !isSpace(html[at]) && html[at] !== ">") at++;
        value = html.slice(valueStart, at);
      }
    }
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return { attributes, end: -1 };
}

const RAW_TEXT = ["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"];

/** The index after the comment that starts at `start`, or -1 when it does not end. */
function commentEnd(html: string, start: number) {
  const at = start + "<!--".length;
  if (html[at] === ">") return at + 1;
  if (html.startsWith("->", at)) return at + 2;
  const close = /--!?>/g;
  close.lastIndex = at;
  const found = close.exec(html);
  return found ? found.index + found[0].length : -1;
}

/**
 * The attributes of each `<meta>` tag of `html`, in O(n) time. Reads the attributes of every start
 * tag and end tag. A `<` in a quoted value does not start a tag. Skips comments, bogus comments
 * and the content of the elements in `RAW_TEXT`. Stops at a comment, tag or raw text element that
 * does not end, and at `plaintext`. Reads the content of `noscript` as markup.
 */
function metaTags(html: string) {
  const tags: Map<string, string>[] = [];
  const endTags = new Map(
    RAW_TEXT.map((name) => [name, new RegExp(`</${name}(?=[ \\t\\n\\r\\f/>])`, "gi")]),
  );
  const opening = /<!--|<(\/?)([a-zA-Z][^ \t\n\r\f/>]*)|<[!?/]/g;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    let next = -1;
    if (match[0] === "<!--") next = commentEnd(html, match.index);
    else if (!match[2]) {
      const close = html.indexOf(">", match.index + 2);
      next = close === -1 ? -1 : close + 1;
    } else {
      const name = match[2].toLowerCase();
      const { attributes, end } = readAttributes(html, match.index + match[0].length);
      if (end === -1) break;
      const endTag = endTags.get(name);
      if (match[1]) next = end + 1;
      else if (name === "meta") {
        tags.push(attributes);
        next = end + 1;
      } else if (endTag) {
        endTag.lastIndex = end + 1;
        next = endTag.exec(html)?.index ?? -1;
      } else if (name !== "plaintext") next = end + 1;
    }
    if (next === -1) break;
    opening.lastIndex = next;
  }
  return tags;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  AMP: "&",
  quot: '"',
  QUOT: '"',
  apos: "'",
  lt: "<",
  LT: "<",
  gt: ">",
  GT: ">",
};

const REPLACEMENT = "\ufffd";

const decodeCodePoint = (codePoint: number) =>
  codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ? REPLACEMENT
    : String.fromCodePoint(codePoint);

/**
 * `text` with the five XML entities, their HTML upper-case forms, and decimal and hex character
 * references decoded, as in an HTML attribute value. A numeric reference may omit `;`. A named
 * reference other than `apos` may omit `;` when no `=` or letter or digit follows. A reference to
 * 0, to a surrogate or past U+10FFFF becomes U+FFFD.
 */
const decodeEntities = (text: string) =>
  text.replace(
    /&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|(amp|AMP|quot|QUOT|apos|lt|LT|gt|GT);|(amp|AMP|quot|QUOT|lt|LT|gt|GT)(?![=a-zA-Z0-9]))/g,
    (_, decimal?: string, hex?: string, name?: string, legacy?: string) =>
      decimal
        ? decodeCodePoint(Number(decimal))
        : hex
          ? decodeCodePoint(parseInt(hex, 16))
          : NAMED_ENTITIES[name ?? legacy ?? ""],
  );

const IMAGE_KEYS = [
  "og:image:secure_url",
  "og:image:url",
  "og:image",
  "twitter:image:src",
  "twitter:image",
];

/**
 * `text` without the C0 controls and spaces (U+0000 to U+0020) at its start and end, as URL
 * parsing trims. O(n) time.
 */
function trimControls(text: string) {
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= 0x20) start++;
  while (end > start && text.charCodeAt(end - 1) <= 0x20) end--;
  return text.slice(start, end);
}

/**
 * The decoded and trimmed `content` of the first meta tag for the first key of `IMAGE_KEYS`, or
 * `null`. Skips a tag whose `content` is blank after decoding. A tag has a key when the key is one
 * of the whitespace-separated words of its decoded `property`, or is its whole decoded `name`.
 * Attribute names and keys match without case. Values may be quoted or not. Runs in O(n) time.
 */
export function extractPageImage(html: string): string | null {
  const links = metaTags(html).flatMap((tag) => {
    const link = trimControls(decodeEntities(tag.get("content") ?? ""));
    if (!link) return [];
    const property = decodeEntities(tag.get("property") ?? "").toLowerCase();
    const name = decodeEntities(tag.get("name") ?? "").toLowerCase();
    const keys = [...property.split(/[ \t\n\r\f]+/), name];
    return [{ keys, link }];
  });
  for (const key of IMAGE_KEYS) {
    const found = links.find(({ keys }) => keys.includes(key));
    if (found) return found.link;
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
  async function publicAddresses(host: string, signal: AbortSignal) {
    const family = isIP(host);
    if (family) return isPublic(host) ? [{ address: host, family }] : null;
    const addresses = await resolve(host, signal).catch((error: unknown) => {
      if (error instanceof DnsFailure) throw error;
      return [];
    });
    return addresses.length > 0 && addresses.every(({ address }) => isPublic(address))
      ? addresses
      : null;
  }

  const lookupFor =
    (signal: AbortSignal): LookupFunction =>
    (host, options, callback) => {
      const refuse = (error: Error) => (options.all ? callback(error, []) : callback(error, ""));
      const family =
        typeof options.family === "string" ? FAMILIES[options.family] : options.family || 0;
      publicAddresses(host, signal).then((checked) => {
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
      send(
        url,
        { agent: false, lookup: lookupFor(signal), signal, headers: { "User-Agent": USER_AGENT } },
        resolve,
      )
        .on("error", reject)
        .end();
    });

  const isPublicUrl = async (url: URL, signal: AbortSignal) =>
    isWebUrl(url) && (await publicAddresses(hostOf(url), signal)) !== null;

  async function answer(response: IncomingMessage, url: URL, signal: AbortSignal): Promise<Reply> {
    if ((response.statusCode ?? 0) >= 400) {
      response.destroy();
      return failure(502, "failed to fetch url");
    }
    if ((response.headers["content-type"] ?? "").toLowerCase().startsWith("image/")) {
      response.destroy();
      return { status: 200, body: { resolved_url: url.href } };
    }
    const found = extractPageImage(await readPage(response));
    if (!found) return failure(404, "could not find an image on this page");
    const image = URL.parse(found, url.href);
    if (!image || !(await until(signal, () => isPublicUrl(image, signal))))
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
