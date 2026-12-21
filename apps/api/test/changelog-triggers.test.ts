// SDA-A12: an edit made straight in the database, not through any API, must reach phones.
import { and, desc, eq, gt, max } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { changelog, media, model_releases, species_en } from "../src/db/schema.ts";
import { createLocalDb } from "./local-db.ts";
import { release } from "./model-release.ts";

const local = createLocalDb();
afterAll(() => local.close());

const undo = new Error("undo");
type Tx = Parameters<Parameters<typeof local.db.transaction>[0]>[0];

/** Runs `work` in a transaction on the local database, then rolls it back. */
async function rolledBack(work: (tx: Tx) => Promise<void>) {
  const run = local.db.transaction(async (tx) => {
    await work(tx);
    throw undo;
  });
  await expect(run).rejects.toBe(undo);
}

/** The version that `/api/bundle` reports: the highest in the changelog, or 1 when it is empty. */
async function bundleVersion(tx: Tx): Promise<number> {
  const [row] = await tx.select({ version: max(changelog.version) }).from(changelog);
  return row?.version ?? 1;
}

/** What a phone that holds `since` is told has changed, newest first. */
const changesAfter = (tx: Tx, since: number) =>
  tx
    .select({
      version: changelog.version,
      entity_type: changelog.entity_type,
      entity_id: changelog.entity_id,
      operation: changelog.operation,
    })
    .from(changelog)
    .where(gt(changelog.version, since))
    .orderBy(desc(changelog.version));

async function firstSpeciesId(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ id: species_en.species_id })
    .from(species_en)
    .orderBy(species_en.species_id)
    .limit(1);
  if (!row) throw new Error("The local database has no species. Run `pnpm supabase db reset`.");
  return row.id;
}

describe("changelog triggers", () => {
  it("raises the bundle version and lists a species edited in the database", () =>
    rolledBack(async (tx) => {
      const id = await firstSpeciesId(tx);
      const before = await bundleVersion(tx);

      await tx
        .update(species_en)
        .set({ habitat: "Edited in the database" })
        .where(eq(species_en.species_id, id));

      expect(await bundleVersion(tx)).toBe(before + 1);
      expect(await changesAfter(tx, before)).toEqual([
        { version: before + 1, entity_type: "species", entity_id: id, operation: "UPDATE" },
      ]);
    }));

  it("lists a media row added in the database", () =>
    rolledBack(async (tx) => {
      const id = await firstSpeciesId(tx);
      const before = await bundleVersion(tx);

      const [added] = await tx
        .insert(media)
        .values({
          species_id: id,
          species_name: "Added in the database",
          media_type: "image",
          download_link: "https://example.org/added.webp",
        })
        .returning({ id: media.media_id });

      expect(await changesAfter(tx, before)).toEqual([
        { version: before + 1, entity_type: "media", entity_id: added?.id, operation: "CREATE" },
      ]);
    }));

  it("reaches a phone that holds version 1 when the changelog is empty", () =>
    rolledBack(async (tx) => {
      const id = await firstSpeciesId(tx);
      await tx.delete(changelog);
      expect(await bundleVersion(tx)).toBe(1);

      await tx
        .update(species_en)
        .set({ habitat: "First edit" })
        .where(eq(species_en.species_id, id));

      expect(await changesAfter(tx, 1)).toHaveLength(1);
    }));

  it("keeps the edit and its changelog row in the same transaction", async () => {
    const id = await local.db.transaction(firstSpeciesId);
    const rows = (db: Pick<typeof local.db, "select">) =>
      db
        .select({ id: changelog.change_id })
        .from(changelog)
        .where(and(eq(changelog.entity_type, "species"), eq(changelog.entity_id, id)));
    const before = await rows(local.db);

    await rolledBack(async (tx) => {
      await tx
        .update(species_en)
        .set({ habitat: "Rolled back" })
        .where(eq(species_en.species_id, id));
      expect(await rows(tx)).toHaveLength(before.length + 1);
    });

    expect(await rows(local.db)).toHaveLength(before.length);
  });
});

// SDA-B21: a model release reaches phones the same way, through the changelog version.
describe("model releases", () => {
  const ids = (id: number): [number, number] => [id, id];

  it("raises the bundle version when a release is added and when it is retired", () =>
    rolledBack(async (tx) => {
      const id = await firstSpeciesId(tx);
      const before = await bundleVersion(tx);

      const [added] = await tx
        .insert(model_releases)
        .values(release("trigger-test", "c", ids(id)))
        .returning({ id: model_releases.release_id });
      await tx
        .update(model_releases)
        .set({ active: false })
        .where(eq(model_releases.release_id, added?.id ?? 0));

      expect(await changesAfter(tx, before)).toEqual([
        { version: before + 2, entity_type: "model", entity_id: added?.id, operation: "UPDATE" },
        { version: before + 1, entity_type: "model", entity_id: added?.id, operation: "CREATE" },
      ]);
    }));

  it.each<[string, Partial<typeof model_releases.$inferInsert>, string]>([
    ["more classes than labels", { num_classes: 3 }, "model_releases_labels_check"],
    ["fewer classes than labels", { num_classes: 1 }, "model_releases_labels_check"],
    [
      "labels out of output order",
      {
        labels: [
          { class_index: 1, species_id: 1, scientific_name: "a" },
          { class_index: 0, species_id: 1, scientific_name: "b" },
        ],
      },
      "model_releases_labels_check",
    ],
    [
      "a file not named by its hash",
      { file_url: "https://example.org/models/latest.tflite" },
      "model_releases_file_url_check",
    ],
  ])("refuses %s and logs nothing", (_, overrides, constraint) =>
    rolledBack(async (tx) => {
      const id = await firstSpeciesId(tx);
      const before = await bundleVersion(tx);
      // A nested transaction is a savepoint, so the failed insert leaves `tx` usable.
      const insert = tx.transaction((inner) =>
        inner.insert(model_releases).values(release("refused", "d", ids(id), overrides)),
      );
      await expect(insert).rejects.toMatchObject({
        cause: { code: "23514", constraint_name: constraint },
      });
      expect(await changesAfter(tx, before)).toEqual([]);
    }),
  );
});
