/**
 * SDA-B02 contract tests, group 4: Excel import, translate, AI identify, health
 * and the two web pages.
 *
 * Same setup as sync-routes.contract.ts: every test calls CONTRACT_BASE_URL over
 * HTTP, so one suite checks Flask and Hono, and the expected answers are Flask's.
 *
 * Two parts:
 *   1. Public routes and refusals. These never change data.
 *   2. Signed-in admin checks. They run only with CONTRACT_WRITES=1 against
 *      localhost and sign in with the local seed admin (name "admin", password
 *      "admin"). They only send requests that Flask refuses before touching the
 *      database, plus /audit-species, which reads the file and saves nothing.
 *      /upload-species is never sent a real file, so no species are added.
 *      The session is logged out afterwards.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE_URL = process.env.CONTRACT_BASE_URL?.replace(/\/+$/, "");
if (!BASE_URL) {
  throw new Error(
    "Set CONTRACT_BASE_URL, for example http://localhost:5000 (Flask) or http://localhost:3000 (Hono).",
  );
}

const IS_LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(BASE_URL).hostname);
const WRITES_ON = process.env.CONTRACT_WRITES === "1" && IS_LOCAL;

// The local seed account from supabase/seed.sql. It exists only in the local database.
const SEED_ADMIN = { name: "admin", password: "admin" };

type Json = Record<string, unknown>;

async function read(res: Response) {
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON: keep the text so the failing test shows it
  }
  return { status: res.status, type: res.headers.get("content-type") ?? "", body: parsed };
}

async function call(path: string, method = "GET", body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = token;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return read(res);
}

/** Sends a multipart form, the way the admin site uploads files. */
async function upload(path: string, form: FormData, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = token;
  return read(await fetch(`${BASE_URL}${path}`, { method: "POST", headers, body: form }));
}

/** Expects a JSON reply with this status, and returns its body. */
function expectJson(reply: Awaited<ReturnType<typeof read>>, label: string, status: number) {
  expect(reply.status, `${label} status, body ${JSON.stringify(reply.body)}`).toBe(status);
  expect(reply.type, `${label} content type`).toContain("application/json");
  return reply.body as Json;
}

async function json(path: string, status: number, method = "GET", body?: unknown, token?: string) {
  return expectJson(await call(path, method, body, token), `${method} ${path}`, status);
}

const sortedKeys = (body: Json) => Object.keys(body).sort();

// ---- 1. Public routes ----

describe("Web pages", () => {
  for (const path of ["/", "/privacy"]) {
    it(`GET ${path} returns an HTML page`, async () => {
      const reply = await call(path);
      expect(reply.status, `GET ${path} status`).toBe(200);
      expect(reply.type, `GET ${path} content type`).toContain("text/html");
    });
  }
});

describe("Health routes", () => {
  it("GET /health says the API and database are up", async () => {
    expect(await json("/health", 200)).toEqual({ status: "healthy", database: "connected" });
  });

  // The body of /api/health is being changed to {"status": "ok"} in SDA-S04 (#262).
  // Until that is merged, only the status and the JSON type are pinned here.
  it("GET /api/health answers 200 with JSON", async () => {
    const body = await json("/api/health", 200);
    expect(typeof body).toBe("object");
  });
});

// ---- Admin routes refuse a caller without a valid admin session ----
// /upload-species and /audit-species are already covered in species-media.contract.ts.

const ADMIN_ROUTES: [method: string, path: string, body?: unknown][] = [
  ["POST", "/translate", { text: ["hello"] }],
];

describe("Admin translate route refuses a caller without a session", () => {
  for (const [method, path, body] of ADMIN_ROUTES) {
    it(`${method} ${path} with no token`, async () => {
      expect(await json(path, 401, method, body)).toEqual({ error: "missing admin token" });
    });
    it(`${method} ${path} with a made-up token`, async () => {
      expect(await json(path, 401, method, body, "not-a-real-token")).toEqual({
        error: "invalid token",
      });
    });
  }
});

// ---- POST /api/ai/identify (public, used by the field app camera) ----
// If the AI model did not load, Flask answers every request with 503
// model_unavailable before it looks at the upload. The upload checks below are
// then skipped, and the 503 itself is checked instead.

const AI_ERROR = (code: string, message: string) => ({ status: "error", error: { code, message } });

describe("POST /api/ai/identify", () => {
  let modelLoaded = true;

  beforeAll(async () => {
    const reply = await upload("/api/ai/identify", new FormData());
    modelLoaded = reply.status !== 503;
  });

  it("answers 503 model_unavailable when the model is not loaded", async (ctx) => {
    if (modelLoaded) ctx.skip();
    const body = expectJson(
      await upload("/api/ai/identify", new FormData()),
      "POST /api/ai/identify",
      503,
    );
    expect(body).toEqual(
      AI_ERROR("model_unavailable", "Species identification is temporarily unavailable."),
    );
  });

  it("refuses a request with no image", async (ctx) => {
    if (!modelLoaded) ctx.skip();
    const body = expectJson(
      await upload("/api/ai/identify", new FormData()),
      "POST /api/ai/identify",
      400,
    );
    expect(body).toEqual(AI_ERROR("missing_image", "An image file is required."));
  });

  it("refuses an empty image file", async (ctx) => {
    if (!modelLoaded) ctx.skip();
    const form = new FormData();
    form.append("image", new Blob([]), "empty.jpg");
    const body = expectJson(await upload("/api/ai/identify", form), "POST /api/ai/identify", 400);
    expect(body).toEqual(AI_ERROR("empty_image", "The uploaded image is empty."));
  });

  it("refuses a file that is not an image, even when named .jpg", async (ctx) => {
    if (!modelLoaded) ctx.skip();
    const form = new FormData();
    form.append("image", new Blob(["this is not an image"]), "fake.jpg");
    const body = expectJson(await upload("/api/ai/identify", form), "POST /api/ai/identify", 400);
    expect(body).toEqual(AI_ERROR("invalid_image", "The uploaded file is not a valid image."));
  });
});

// ---- 2. Signed-in admin checks (local stack only) ----

// A small species file with known problems, for /audit-species. It is only read,
// never saved: one duplicate scientific name, one bad leaf type, one bad fruit
// type, one empty common name, and six of the ten required columns missing.
const AUDIT_CSV = [
  "scientific_name,common_name,leaf_type,fruit_type",
  "Contractus testii,One,Simple,Drupe",
  "Contractus testii,Two,Needle,Pod",
  "Contractus secundus,,Simple,Berry",
].join("\n");

const REQUIRED_COLUMNS = [
  "scientific_name",
  "common_name",
  "etymology",
  "habitat",
  "identification_characters",
  "leaf_type",
  "fruit_type",
  "phenology",
  "seed_germination",
  "pest",
];

const MISSING_COLUMNS = [
  "etymology",
  "habitat",
  "identification_characters",
  "phenology",
  "seed_germination",
  "pest",
];

describe.runIf(WRITES_ON)("Signed-in admin checks (local stack only)", () => {
  let access = "";

  beforeAll(async () => {
    const body = await json("/api/auth/admin-login", 200, "POST", SEED_ADMIN);
    access = body.access_token as string;
  });

  afterAll(async () => {
    if (access) await call("/api/auth/admin-logout", "POST", undefined, access);
  });

  it("translate refuses an empty body", async () => {
    expect(await json("/translate", 400, "POST", {}, access)).toEqual({ error: "Invalid" });
  });

  it("translate refuses an empty text list", async () => {
    expect(await json("/translate", 400, "POST", { text: [] }, access)).toEqual({
      error: "No text provided",
    });
  });

  it("upload-species refuses a request with no file", async () => {
    const form = new FormData();
    form.append("note", "no file here");
    const body = expectJson(
      await upload("/upload-species", form, access),
      "POST /upload-species",
      400,
    );
    expect(body).toEqual({ error: "No file part" });
  });

  it("audit-species refuses a request with no file", async () => {
    const form = new FormData();
    form.append("note", "no file here");
    const body = expectJson(
      await upload("/audit-species", form, access),
      "POST /audit-species",
      400,
    );
    expect(body).toEqual({ error: "No file part" });
  });

  it("audit-species returns a data quality report and saves nothing", async () => {
    const form = new FormData();
    form.append("file", new Blob([AUDIT_CSV], { type: "text/csv" }), "contract-audit.csv");
    const body = expectJson(
      await upload("/audit-species", form, access),
      "POST /audit-species",
      200,
    );
    expect(sortedKeys(body)).toEqual(["report", "status"]);
    expect(body.status).toBe("success");

    const report = body.report as Json;
    expect(sortedKeys(report)).toEqual([
      "duplicate_scientific_names",
      "duplicates_count",
      "empty_rows",
      "fruit_type_invalid_values",
      "has_blockers",
      "leaf_type_invalid_values",
      "missing_required_columns",
      "missing_values_by_column",
      "notes",
      "required_columns",
      "rows",
      "total_missing_values",
    ]);
    expect(report.rows).toBe(3);
    expect(report.empty_rows).toBe(0);
    expect(report.required_columns).toEqual(REQUIRED_COLUMNS);
    expect(report.missing_required_columns).toEqual(MISSING_COLUMNS);
    expect(report.duplicate_scientific_names).toEqual(["Contractus testii"]);
    expect(report.duplicates_count).toBe(1);
    expect(report.leaf_type_invalid_values).toEqual(["Needle"]);
    expect(report.fruit_type_invalid_values).toEqual(["Berry"]);
    expect(report.has_blockers).toBe(true);

    // 1 empty common name, plus 3 rows for each of the 6 missing columns
    const missing = report.missing_values_by_column as Json;
    expect(missing.common_name).toBe(1);
    for (const column of MISSING_COLUMNS) expect(missing[column]).toBe(3);
    expect(report.total_missing_values).toBe(19);
    expect(Array.isArray(report.notes)).toBe(true);
  });
});
