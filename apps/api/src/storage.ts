const UPLOAD_TIMEOUT_MS = 60_000;
const REMOVE_TIMEOUT_MS = 10_000;

type Settings = { url?: string; key?: string; publicUrl?: string };

const isHttpUrl = (text: string) =>
  URL.canParse(text) && ["http:", "https:"].includes(new URL(text).protocol);

const baseUrl = (url: string) => `${url.replace(/\/+$/, "")}/storage/v1/object`;

/**
 * A client of the Supabase Storage REST API, or `null` when `url` or `key` is missing or cannot be
 * sent in a request. `publicUrl` is the base of the links, and defaults to `url`. The key goes to
 * `url` only. A redirect is an error. An upload fails after 60 seconds, a removal after 10.
 */
export function createStorage({ url, key, publicUrl }: Settings) {
  if (!url || !key || !isHttpUrl(url) || !/^[\x21-\x7e]+$/.test(key)) return null;
  if (publicUrl && !isHttpUrl(publicUrl)) return null;
  const base = baseUrl(url);
  const publicBase = baseUrl(publicUrl || url);

  async function call(method: string, path: string, ms: number, type: string, body: string | Blob) {
    const response = await fetch(`${base}/${path}`, {
      method,
      body,
      headers: {
        apikey: key ?? "",
        Authorization: `Bearer ${key}`,
        "Content-Type": type,
        "x-upsert": "false",
      },
      redirect: "error",
      signal: AbortSignal.timeout(ms),
    });
    const answer = await response.text();
    if (!response.ok)
      throw new Error(`Storage answered ${response.status}: ${answer.slice(0, 300)}`);
  }

  return {
    upload: (bucket: string, path: string, body: Blob, contentType: string) =>
      call("POST", `${bucket}/${path}`, UPLOAD_TIMEOUT_MS, contentType, body),
    remove: (bucket: string, path: string) =>
      call(
        "DELETE",
        bucket,
        REMOVE_TIMEOUT_MS,
        "application/json",
        JSON.stringify({ prefixes: [path] }),
      ),
    publicUrl: (bucket: string, path: string) => `${publicBase}/public/${bucket}/${path}`,
  };
}

export type Storage = NonNullable<ReturnType<typeof createStorage>>;
