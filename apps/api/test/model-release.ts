import type { ModelLabel } from "@sda/shared/bundle";
import type { model_releases } from "../src/db/schema.ts";

/** A hash made of one repeated hex digit, so each test release can have its own file. */
export const hashOf = (digit: string) => digit.repeat(64);

/** Two labels in output order, pointing at `ids`. */
export const labelsFor = (ids: [number, number]): ModelLabel[] => [
  { class_index: 0, species_id: ids[0], scientific_name: "Casuarina equisetifolia" },
  { class_index: 1, species_id: ids[1], scientific_name: "Tectona grandis" },
];

/** A valid `model_releases` row for SDA-B21 tests. `overrides` replaces any column. */
export function release(
  version: string,
  digit: string,
  ids: [number, number],
  overrides: Partial<typeof model_releases.$inferInsert> = {},
): typeof model_releases.$inferInsert {
  const sha256 = hashOf(digit);
  return {
    version,
    sha256,
    file_url: `http://127.0.0.1:54321/storage/v1/object/public/models/${sha256}.tflite`,
    size_bytes: 9_534_972,
    num_classes: 2,
    labels: labelsFor(ids),
    ...overrides,
  };
}

/** What `/api/bundle` sends for `row` as its `model`. */
export const asBundleModel = (row: typeof model_releases.$inferInsert) => ({
  version: row.version,
  url: row.file_url,
  sha256: row.sha256,
  size_bytes: row.size_bytes,
  labels: row.labels,
});
