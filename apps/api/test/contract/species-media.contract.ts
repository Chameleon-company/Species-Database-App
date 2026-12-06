/**
 * SDA-B02 contract tests, group 2: species and media reads and writes.
 *
 * Same setup as sync-routes.contract.ts: every test calls CONTRACT_BASE_URL over
 * HTTP, so one suite checks Flask and Hono, and the expected answers are Flask's.
 *
 * Three parts:
 *   1. Admin routes refuse a caller with no session or a made-up token (401).
 *   2. Public reads: species videos and species search.
 *   3. Admin writes, which change data. They run only when you switch them on with
 *      CONTRACT_WRITES=1, and only against localhost. Each test deletes what it creates.
 *      They sign in with the local seed admin (name "admin", password "admin").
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

type Json = Record<string, unknown>;

async function call(path: string, method = "GET", body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = token;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON: keep the text so the failing test shows it
  }
  return { status: res.status, type: res.headers.get("content-type") ?? "", body: parsed };
}

/** Expects a JSON reply with this status, and returns its body. */
async function json(path: string, status: number, method = "GET", body?: unknown, token?: string) {
  const reply = await call(path, method, body, token);
  expect(reply.status, `${method} ${path} status, body ${JSON.stringify(reply.body)}`).toBe(status);
  expect(reply.type, `${method} ${path} content type`).toContain("application/json");
  return reply.body as Json;
}

// ---- 1. Admin routes refuse a caller without a valid admin session ----

// Every species and media admin route, with a body good enough to pass validation,
// so a 400 for a missing field can never look like the guard.
const ADMIN_ROUTES: [method: string, path: string, body?: unknown][] = [
  ["GET", "/api/species/1"],
  ["PUT", "/api/species/1", { common_name: "Changed" }],
  ["DELETE", "/api/species/1"],
  ["PUT", "/api/species/1/english", { common_name: "Changed" }],
  ["PUT", "/api/species/1/tetum", { common_name: "Changed" }],
  ["POST", "/species", { scientific_name: "Contractus testii" }],
  ["POST", "/upload-species"],
  ["POST", "/audit-species"],
  ["GET", "/upload-media"],
  [
    "POST",
    "/upload-media",
    { species_id: 1, media_type: "image", download_link: "https://example.com/a.jpg" },
  ],
  ["POST", "/upload-media/file"],
  ["PUT", "/upload-media/1", { alt_text: "Changed" }],
  ["DELETE", "/upload-media/1"],
  ["POST", "/api/species/1/videos", { download_link: "https://example.com/v.mp4" }],
  ["PUT", "/api/media/videos/1", { alt_text: "Changed" }],
  ["DELETE", "/api/media/videos/1"],
  ["GET", "/api/resolve-image?url=https://example.com/a.jpg"],
];

describe("Admin species and media routes refuse a caller without a session", () => {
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

// ---- 2. Public reads ----

// A species that exists, read from the bundle once.
let knownSpeciesId = 0;
let knownCommonName = "";
beforeAll(async () => {
  const bundle = await json("/api/bundle", 200);
  const first = (bundle.species_en as Json[])[0];
  knownSpeciesId = first.species_id as number;
  knownCommonName = first.common_name as string;
});

describe("GET /api/species/<id>/videos", () => {
  it("lists the videos of a species that exists", async () => {
    const body = await json(`/api/species/${knownSpeciesId}/videos`, 200);
    expect(Object.keys(body).sort()).toEqual(["species_id", "videos"]);
    expect(body.species_id).toBe(knownSpeciesId);
    expect(Array.isArray(body.videos)).toBe(true);
    for (const video of body.videos as Json[]) {
      expect(Object.keys(video).sort()).toEqual([
        "alt_text",
        "download_link",
        "media_id",
        "species_id",
        "species_name",
        "storage_version",
        "streaming_link",
      ]);
    }
  });

  it("answers 404 for a species that does not exist", async () => {
    expect(await json("/api/species/999999/videos", 404)).toEqual({
      error: "species 999999 not found",
    });
  });
});

describe("GET /api/species/search", () => {
  it("refuses an empty query", async () => {
    expect(await json("/api/species/search?q=", 400)).toEqual({ error: "query is needed" });
  });

  it("refuses a query longer than 100 characters", async () => {
    expect(await json(`/api/species/search?q=${"a".repeat(101)}`, 400)).toEqual({
      error: "query too long (max 100 characters)",
    });
  });

  it("finds a species by its common name, with three fields per result", async () => {
    const reply = await call(`/api/species/search?q=${encodeURIComponent(knownCommonName)}`);
    expect(reply.status).toBe(200);
    const results = reply.body as Json[];
    expect(Array.isArray(results)).toBe(true);
    expect(
      results.some((row) => row.species_id === knownSpeciesId),
      "the searched species is in the results",
    ).toBe(true);
    for (const row of results) {
      expect(Object.keys(row).sort()).toEqual(["common_name", "scientific_name", "species_id"]);
    }
  });

  it("treats commas and dots as text, not filter syntax", async () => {
    const reply = await call(`/api/species/search?q=${encodeURIComponent("a,b.c")}`);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual([]);
  });
});

// ---- 3. Admin writes (local only, switched on with CONTRACT_WRITES=1) ----

const NEW_SPECIES = {
  scientific_name: "Contractus testii",
  common_name: "Contract test tree",
  etymology: "",
  habitat: "",
  identification_character: "",
  leaf_type: "Simple",
  fruit_type: "Berry",
  phenology: "",
  seed_germination: "",
  pest: "",
  scientific_name_tetum: "Contractus testii",
  common_name_tetum: "Ai kontratu",
  etymology_tetum: "",
  habitat_tetum: "",
  identification_character_tetum: "",
  leaf_type_tetum: "Simples",
  fruit_type_tetum: "Fuan",
  phenology_tetum: "",
  seed_germination_tetum: "",
  pest_tetum: "",
};

describe.runIf(WRITES_ON)("Admin species writes (local stack only)", () => {
  let token = "";
  let createdId: number | null = null;

  beforeAll(async () => {
    const login = await json("/api/auth/admin-login", 200, "POST", {
      name: "admin",
      password: "admin",
    });
    token = login.access_token as string;
  });

  // Clean up even if a test failed halfway: find the test species by name and delete it.
  afterAll(async () => {
    if (!token) return;
    const bundle = await json("/api/bundle", 200);
    for (const row of bundle.species_en as Json[]) {
      if (row.scientific_name === NEW_SPECIES.scientific_name) {
        await call(`/api/species/${String(row.species_id)}`, "DELETE", undefined, token);
      }
    }
  });

  it("creates a species", async () => {
    const reply = await call("/species", "POST", NEW_SPECIES, token);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const bundle = await json("/api/bundle", 200);
    const row = (bundle.species_en as Json[]).find(
      (r) => r.scientific_name === NEW_SPECIES.scientific_name,
    );
    expect(row, "the new species is in the bundle").toBeDefined();
    createdId = row?.species_id as number;
  });

  it("refuses a duplicate scientific name with 409", async () => {
    const body = await json("/species", 409, "POST", NEW_SPECIES, token);
    expect(body.error).toBe(
      `Error the scientific name'${NEW_SPECIES.scientific_name}' is already there`,
    );
  });

  it("reads the new species back", async () => {
    expect(createdId, "created in the first test").not.toBeNull();
    const body = await json(`/api/species/${String(createdId)}`, 200, "GET", undefined, token);
    expect(body.common_name).toBe(NEW_SPECIES.common_name);
  });

  it("updates the English and Tetum rows", async () => {
    const body = await json(
      `/api/species/${String(createdId)}`,
      200,
      "PUT",
      { common_name: "Contract test tree 2", common_name_tetum: "Ai kontratu 2" },
      token,
    );
    expect(body).toEqual({ status: "updated", species_id: createdId });
  });

  it("refuses an update with no JSON body", async () => {
    expect(await json(`/api/species/${String(createdId)}`, 400, "PUT", undefined, token)).toEqual({
      error: "missing Json body",
    });
  });

  it("deletes the species", async () => {
    expect(
      await json(`/api/species/${String(createdId)}`, 200, "DELETE", undefined, token),
    ).toEqual({
      status: "deleted",
    });
    const bundle = await json("/api/bundle", 200);
    const still = (bundle.species_en as Json[]).some((r) => r.species_id === createdId);
    expect(still, "the species is gone from the bundle").toBe(false);
  });
});
