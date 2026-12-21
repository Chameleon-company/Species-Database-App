import type { Tables } from "./database.ts";
import type { Media } from "./media.ts";
import type { Species } from "./species.ts";

/**
 * One class of the identification model (SDA-B21). `labels[i].class_index` is `i`, the position
 * in the model's output, and the database refuses labels in any other order.
 */
export type ModelLabel = { class_index: number; species_id: number; scientific_name: string };

/**
 * The newest active `model_releases` row, as `/api/bundle` sends it. The file at `url` is named by
 * its hash, so a new release always has a new URL. A phone downloads it straight from Storage,
 * checks `sha256` and `size_bytes`, and keeps its old model until the new one loads (SDA-I04).
 */
export type BundleModel = {
  version: string;
  url: string;
  sha256: string;
  size_bytes: number;
  labels: ModelLabel[];
};

/**
 * `GET /api/bundle` body. `version` is the latest changelog version, or 1 when the changelog is empty.
 * `model` is null when no release is active. It is optional because Flask's bundle, which the
 * admin still calls, has no `model` key. The Hono bundle always has it.
 */
export type Bundle = {
  version: number;
  species_en: Species[];
  species_tet: Tables<"species_tet">[];
  media: Media[];
  model?: BundleModel | null;
};
