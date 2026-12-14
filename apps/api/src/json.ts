import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** A status, a JSON body and extra response headers, for a route to answer with. */
export type Reply = {
  status: ContentfulStatusCode;
  body: unknown;
  headers?: Record<string, string>;
};

export const failure = (status: ContentfulStatusCode, error: string): Reply => ({
  status,
  body: { error },
});

export const send = (c: Context, { status, body, headers }: Reply) => c.json(body, status, headers);

/**
 * The body of `request`, cut off past `max` bytes. `over()` is true when Content-Length is above
 * `max`, and once `stream` has passed `max`. `stream` then errors. `stream` is `null` when `over()`
 * is already true, and for a request with no body. Check `over()` first.
 */
export function capBody(request: Request, max: number) {
  let size = Number(request.headers.get("Content-Length") ?? 0);
  const over = () => size > max;
  if (over()) return { stream: null, over };
  size = 0;
  const stream =
    request.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (over()) controller.error(new Error("the body is too large"));
          else controller.enqueue(chunk);
        },
      }),
    ) ?? null;
  return { stream, over };
}

const JSON_TYPE = /^application\/([^;\s]+\+)?json\s*(;|$)/i;
const MAX_JSON_BYTES = 1024 * 1024;
const JSON_TOO_LARGE = failure(413, "the JSON body is too large");

type Read = { object: Record<string, unknown> } | { refusal: Reply };

async function readObject(request: Request, missing: Reply): Promise<Read> {
  if (!JSON_TYPE.test(request.headers.get("Content-Type") ?? "")) return { refusal: missing };
  const body = capBody(request, MAX_JSON_BYTES);
  if (body.over()) return { refusal: JSON_TOO_LARGE };
  try {
    const bytes = await new Response(body.stream).arrayBuffer();
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
    return isObject && Object.keys(value).length > 0
      ? { object: value as Record<string, unknown> }
      : { refusal: missing };
  } catch {
    return { refusal: body.over() ? JSON_TOO_LARGE : missing };
  }
}

/**
 * Answers with `use` of the JSON object in the request body. A body over 1 MB is `413`. Any other
 * body, and an empty object, is `400` with the text `missing`.
 */
export async function withObject(
  c: Context,
  missing: string,
  use: (object: Record<string, unknown>) => Promise<Reply>,
): Promise<Reply> {
  const read = await readObject(c.req.raw, failure(400, missing));
  return "refusal" in read ? read.refusal : use(read.object);
}

/** True for a string that PostgreSQL text can hold without a change. */
export const isText = (value: unknown): value is string =>
  typeof value === "string" && !/[\p{Surrogate}\0]/u.test(value);

/** True for a string of at most `length` characters, as PostgreSQL counts them. */
export const fits = (value: string, length: number | undefined) =>
  length === undefined || Array.from(value).length <= length;
