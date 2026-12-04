import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** A status and a JSON body, for a route to answer with. */
export type Reply = { status: ContentfulStatusCode; body: unknown };

export const failure = (status: ContentfulStatusCode, error: string): Reply => ({
  status,
  body: { error },
});

export const send = (c: Context, { status, body }: Reply) => c.json(body, status);

const JSON_TYPE = /^application\/([^;\s]+\+)?json\s*(;|$)/i;

/** The JSON object in the request body, or `null` for any other body and for an empty object. */
export async function readObject(c: Context): Promise<Record<string, unknown> | null> {
  if (!JSON_TYPE.test(c.req.header("Content-Type") ?? "")) return null;
  try {
    const bytes = await c.req.arrayBuffer();
    const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const isObject = typeof body === "object" && body !== null && !Array.isArray(body);
    return isObject && Object.keys(body).length > 0 ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** True for a string that PostgreSQL text can hold without a change. */
export const isText = (value: unknown): value is string =>
  typeof value === "string" && !/[\p{Surrogate}\0]/u.test(value);

/** True for a string of at most `length` characters, as PostgreSQL counts them. */
export const fits = (value: string, length: number | undefined) =>
  length === undefined || Array.from(value).length <= length;
