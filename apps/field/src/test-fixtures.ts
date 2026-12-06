import type { Bundle } from "@sda/shared/bundle";
import type { Media } from "@sda/shared/media";
import type { Species } from "@sda/shared/species";
import { IDBFactory } from "fake-indexeddb";
import { openDb } from "./db.ts";

/** An empty in-memory database, separate from every other one. */
export const freshDb = () => openDb(new IDBFactory());

export const species = (species_id: number, common_name = `Common ${species_id}`): Species => ({
  species_id,
  scientific_name: `Scientific ${species_id}`,
  common_name,
  leaf_type: "Simple",
  fruit_type: "Drupe",
  definition: null,
  etymology: null,
  habitat: null,
  identification_character: null,
  phenology: null,
  seed_germination: null,
  pest: null,
});

export const photoUrl = (media_id: number) => `http://files.test/${media_id}.jpg`;

export const media = (media_id: number, over: Partial<Media> = {}): Media => ({
  media_id,
  species_id: 1,
  species_name: "Scientific 1",
  media_type: "image",
  download_link: photoUrl(media_id),
  streaming_link: null,
  alt_text: null,
  storage_version: 1,
  ...over,
});

export const bundle = (over: Partial<Bundle> = {}): Bundle => ({
  version: 1,
  species_en: [species(1), species(2)],
  species_tet: [species(1), species(2)],
  media: [],
  ...over,
});
