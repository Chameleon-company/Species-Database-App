/**
 * SDA-B02 contract tests, group 1: the routes the field app syncs from.
 *
 * Every test sends a real HTTP request to CONTRACT_BASE_URL, so one suite checks
 * both APIs. The expected answers are Flask's, error text included, because the
 * Hono API copies Flask before we switch (SDA-B07).
 *
 * The suite only reads. It never writes, so it is safe on any database, but run
 * it on the local stack (pnpm run dev) so both APIs read the same data.
 */
import { beforeAll, describe, expect, it } from "vitest";

const BASE_URL = process.env.CONTRACT_BASE_URL?.replace(/\/+$/, "");
if (!BASE_URL) {
  throw new Error(
    "Set CONTRACT_BASE_URL, for example http://localhost:5000 (Flask) or http://localhost:3000 (Hono).",
  );
}

type Json = Record<string, unknown>;
type Reply = { status: number; type: string; body: unknown };

async function call(path: string, method = "GET"): Promise<Reply> {
  const res = await fetch(`${BASE_URL}${path}`, { method });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: keep the text so the failing test shows it
  }
  return { status: res.status, type: res.headers.get("content-type") ?? "", body };
}

/** Expects a JSON reply with this status, and returns its body. */
async function json(path: string, status: number, method = "GET"): Promise<Json> {
  const reply = await call(path, method);
  expect(reply.status, `${method} ${path} status`).toBe(status);
  expect(reply.type, `${method} ${path} content type`).toContain("application/json");
  return reply.body as Json;
}

// ---- Field-by-field row shapes (the columns in apps/api/src/db/schema.ts) ----

type Kind = "integer" | "text" | "text or null" | "image, video or null";

const SPECIES_FIELDS: Record<string, Kind> = {
  species_id: "integer",
  scientific_name: "text",
  common_name: "text",
  etymology: "text or null",
  habitat: "text or null",
  identification_character: "text or null",
  leaf_type: "text",
  fruit_type: "text",
  phenology: "text or null",
  seed_germination: "text or null",
  pest: "text or null",
  definition: "text or null",
};

const MEDIA_FIELDS: Record<string, Kind> = {
  media_id: "integer",
  species_id: "integer",
  species_name: "text",
  media_type: "image, video or null",
  download_link: "text",
  streaming_link: "text or null",
  alt_text: "text or null",
  storage_version: "integer",
};

function fits(value: unknown, kind: Kind): boolean {
  if (kind === "integer") return Number.isInteger(value);
  if (kind === "text") return typeof value === "string";
  if (kind === "text or null") return value === null || typeof value === "string";
  return value === null || value === "image" || value === "video";
}

/** Every row has exactly these fields, and every value has the right type. */
function expectRows(rows: unknown, fields: Record<string, Kind>, where: string) {
  expect(Array.isArray(rows), `${where} is a list`).toBe(true);
  (rows as Json[]).forEach((row, i) => {
    expect(Object.keys(row).sort(), `${where}[${i}] fields`).toEqual(Object.keys(fields).sort());
    for (const [name, kind] of Object.entries(fields)) {
      expect(
        fits(row[name], kind),
        `${where}[${i}].${name} should be ${kind}, got ${JSON.stringify(row[name])}`,
      ).toBe(true);
    }
  });
}

const sortedKeys = (body: Json) => Object.keys(body).sort();

// The newest changelog version, read from the bundle once for the whole suite.
let latest = 0;
beforeAll(async () => {
  const bundle = await json("/api/bundle", 200);
  latest = bundle.version as number;
});

describe("GET /api/bundle", () => {
  it("returns exactly version, species_en, species_tet and media", async () => {
    const body = await json("/api/bundle", 200);
    expect(sortedKeys(body)).toEqual(["media", "species_en", "species_tet", "version"]);
    expect(
      Number.isInteger(body.version) && (body.version as number) >= 1,
      "version is a whole number, 1 or more",
    ).toBe(true);
  });

  it("covers every species_en and species_tet row field by field", async () => {
    const body = await json("/api/bundle", 200);
    expect((body.species_en as Json[]).length, "the local seed data has species").toBeGreaterThan(
      0,
    );
    expectRows(body.species_en, SPECIES_FIELDS, "species_en");
    expectRows(body.species_tet, SPECIES_FIELDS, "species_tet");
  });

  it("covers every media row field by field", async () => {
    const body = await json("/api/bundle", 200);
    expectRows(body.media, MEDIA_FIELDS, "media");
  });

  it("only links Tetum rows and media to English species that exist", async () => {
    const body = await json("/api/bundle", 200);
    const english = new Set((body.species_en as Json[]).map((row) => row.species_id));
    for (const row of body.species_tet as Json[])
      expect(english.has(row.species_id), `species_tet ${String(row.species_id)}`).toBe(true);
    for (const row of body.media as Json[])
      expect(english.has(row.species_id), `media ${String(row.media_id)}`).toBe(true);
  });
});

describe("GET /api/species/changes", () => {
  it("refuses a missing since_version", async () => {
    expect(await json("/api/species/changes", 400)).toEqual({ error: "since_version required" });
  });

  it("refuses a since_version that is not a number", async () => {
    expect(await json("/api/species/changes?since_version=abc", 400)).toEqual({
      error: "since_version required",
    });
  });

  it("says a client at the newest version is up to date", async () => {
    expect(await json(`/api/species/changes?since_version=${latest}`, 200)).toEqual({
      up_to_date: true,
      latest_version: latest,
      row_count: 0,
    });
  });

  it("tells a client at version 0 how to catch up", async () => {
    const body = await json("/api/species/changes?since_version=0", 200);
    if (body.up_to_date === true) {
      expect(body).toEqual({ up_to_date: true, latest_version: 0, row_count: 0 });
      return;
    }
    expect(body.up_to_date).toBe(false);
    expect(typeof body.force_bundle).toBe("boolean");
    expect(Number.isInteger(body.latest_version) && (body.latest_version as number) > 0).toBe(true);
    if ("reason" in body) {
      expect(sortedKeys(body)).toEqual(["force_bundle", "latest_version", "reason", "up_to_date"]);
      expect(["media_changed", "too_many_changes", "bulk_change"]).toContain(body.reason);
      expect(body.force_bundle).toBe(true);
    } else {
      expect(sortedKeys(body)).toEqual([
        "change_count",
        "force_bundle",
        "latest_version",
        "up_to_date",
      ]);
      expect(Number.isInteger(body.change_count)).toBe(true);
    }
  });
});

describe("GET /api/species/incremental", () => {
  // "sicne" is Flask's spelling. The field app may match on it, so Hono keeps it.
  it("refuses a missing since_version, with Flask's exact error text", async () => {
    expect(await json("/api/species/incremental", 400)).toEqual({
      error: "sicne_version required",
    });
  });

  it("refuses a since_version that is not a number", async () => {
    expect(await json("/api/species/incremental?since_version=abc", 400)).toEqual({
      error: "sicne_version required",
    });
  });

  it("sends nothing to a client at the newest version", async () => {
    expect(await json(`/api/species/incremental?since_version=${latest}`, 200)).toEqual({
      species_en: [],
      species_tet: [],
      deleted_species_ids: [],
      latest_version: latest,
    });
  });

  it("gives a client at version 0 either the changed rows or a full-bundle signal", async () => {
    const body = await json("/api/species/incremental?since_version=0", 200);
    if ("force_bundle" in body) {
      expect(sortedKeys(body)).toEqual(["force_bundle", "latest_version", "reason"]);
      expect(body.force_bundle).toBe(true);
      expect(["bulk_change", "too_many_changes"]).toContain(body.reason);
      expect(body.latest_version).toBe(0);
      return;
    }
    expect(sortedKeys(body)).toEqual([
      "deleted_species_ids",
      "latest_version",
      "species_en",
      "species_tet",
    ]);
    expectRows(body.species_en, SPECIES_FIELDS, "species_en");
    expectRows(body.species_tet, SPECIES_FIELDS, "species_tet");
    const deleted = body.deleted_species_ids as number[];
    expect(deleted.every(Number.isInteger), "deleted ids are whole numbers").toBe(true);
    expect(deleted, "deleted ids are sorted").toEqual([...deleted].sort((a, b) => a - b));
  });
});

describe("Error shape on the sync routes", () => {
  it("answers a wrong method with 405 and Flask's error body", async () => {
    expect(await json("/api/bundle", 405, "POST")).toEqual({ error: "method not allowed" });
  });

  it("answers an unknown path with 404 and Flask's error body", async () => {
    expect(await json("/api/species/does-not-exist", 404)).toEqual({ error: "endpoint not found" });
  });
});
