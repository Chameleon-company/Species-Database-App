# Model releases (SDA-B21)

The field app identifies species on the phone with the LiteRT model (SDA-I04).
This document covers how a new model reaches phones: where the file lives, what `/api/bundle` sends, and how to publish and roll back a release.

## How it fits together

| Piece | Where |
|---|---|
| Release rows | `public.model_releases`, from migration 005 |
| Model files | Public Storage bucket `models`, as `models/<sha256>.tflite` |
| What phones read | The `model` object in `GET /api/bundle` on the Hono API |
| Publish script | `ml/training/publish_model.py` |

One row is one release: the file URL, its SHA-256, its size, the number of classes and the labels.
The file and its labels go up in one `INSERT`, so a release never has a model without labels.
The database refuses the row when:

- the label count differs from `num_classes`, the size of the model output
- a label is out of output order, or lacks `species_id` or `scientific_name`
- the file is not named by its own hash, or the hash is not 64 lowercase hex characters
- the version is already taken

The trigger on `model_releases` writes a `model` changelog row in the same transaction.
That raises the changelog version, so the bundle `ETag` changes.
A phone holding the old `ETag` gets `200` with the new bundle instead of `304`.

## What phones get

`GET /api/bundle` has a `model` key, or `null` when no release is active:

```json
{
  "version": 50,
  "species_en": [],
  "species_tet": [],
  "media": [],
  "model": {
    "version": "2026.12.1",
    "url": "https://<project>.supabase.co/storage/v1/object/public/models/b84d14b8....tflite",
    "sha256": "b84d14b8e9a80f409c9eb68b8e2817079581a6c4519720bb0648b9d4a4c87e59",
    "size_bytes": 9534972,
    "labels": [
      { "class_index": 0, "species_id": 12, "scientific_name": "Casuarina equisetifolia" },
      { "class_index": 1, "species_id": 22, "scientific_name": "Swietenia macrophylla" },
      { "class_index": 2, "species_id": 2, "scientific_name": "Tectona grandis" }
    ]
  }
}
```

- `labels[i]` is output `i` of the model. Use `species_id` to find the species in `species_en` and `species_tet`.
  The phone reads the labels from here, not from `class_labels.txt`.
- The phone downloads `url` straight from Storage, with no key. The API never sends the file.
- The file behind a URL never changes, because the name is the hash. A new model always has a new URL.
  Storage serves it with `Cache-Control: max-age=31536000`.
- `GET /api/species/changes` answers `{"force_bundle": true, "reason": "model_changed"}` when a release changed after the phone's version.
  Only species sync by change, so the phone must load the bundle to see the new `model`.
- The type is `BundleModel` in `packages/shared/src/bundle.ts`.

Phone side, built in SDA-I04: keep the old model until the new file passes the SHA-256 check and loads in LiteRT, then switch and delete the old file.

Only the Hono API sends `model`.
Flask's `/api/bundle` has no `model` key, and its `/api/species/changes` ignores `model` rows.
A phone that syncs from Flask never sees a model release.

## Publishing a release

Run the script on dev first, check the result, then run it on prod.
Each run needs the target project's URL and a `service_role` or `sb_secret_` key in the environment.
The script never prints the key.
`--expect-host` must name the host of `SUPABASE_URL`, or the script stops before it reads anything.

The script:

1. hashes the model and reads `class_labels.txt`
2. stops if the label count differs from the model output size, before any network call
3. maps every label to a `species_id` in the target database, by scientific name, ignoring case and underscores, and stops if a label matches no species or more than one
4. stops if the version already exists
5. uploads the file as `models/<sha256>.tflite`, never overwriting
6. downloads it from the public URL with no key and checks the hash and size
7. adds the release row

The row is added last, so a release never points at a missing file.
If a step after the upload fails, the file stays in the bucket with nothing pointing at it, which is harmless.

`--dry-run` runs steps 1 to 4 and prints the labels it would publish.

The script needs `requests`, and `ai-edge-litert` or `tensorflow` to read the model output size.
`services/flask-api/requirements.txt` and `ml/training/requirements.txt` each have both.

### Local stack

From the repo root, with the local stack running:

```powershell
Get-Content .env.example | ForEach-Object { if ($_ -match '^(SUPABASE_URL|SUPABASE_KEY)=(.*)$') { Set-Item "env:$($Matches[1])" $Matches[2] } }
python ml/training/publish_model.py --version 2026.12.1 --expect-host 127.0.0.1 --dry-run
python ml/training/publish_model.py --version 2026.12.1 --expect-host 127.0.0.1
```

The first line loads the public local URL and key from `.env.example`. That key works only on the local stack.
For a phone or emulator on the same network, set `SUPABASE_PUBLIC_URL` to the computer's LAN address, for example `http://192.168.1.20:54321`, so the stored URL is one the phone can reach.

### Dev, then prod

The person who holds the project's keys runs these.
Never paste a key in Teams, Trello or GitHub.

1. Check that migration 005 is applied on the project. See "Applying 005" in `supabase/schema/migrations/README.md`.
2. Set `SUPABASE_URL` and `SUPABASE_KEY` for the project in your own shell.
3. Run the script with `--dry-run` and `--expect-host <project-ref>.supabase.co`.
   Check that every label maps to the expected species.
4. Run it again without `--dry-run`.
5. Check the bundle: `GET <hono-api>/api/bundle` has the new `model.version`, and the `ETag` changed.
6. Clear the two variables from your shell.

Use the same `--version` on dev and prod for the same file, so both report the same model.

## Rolling back a bad model

Retire it.
The bundle then serves the newest release that is still active:

```sql
update public.model_releases set active = false where version = '2026.12.2';
```

The trigger raises the changelog version, so phones fetch the bundle and switch back to the earlier model.
If no release is left active, `model` is `null`. What a phone does then is part of SDA-I04.
Do not delete the row or the file: a phone may still be downloading it.

To release the same file again later, publish it under a new version.
The upload finds the file already in the bucket and reuses it.

## Things to know

- A label's `species_id` is copied when the release is published.
  If that species is deleted or renumbered later, publish a new release.
- `copy-prod-to-dev` copies species and media only. Dev keeps its own releases, whose URLs point at dev Storage.
- The 50 MiB bucket limit is the Free plan's largest file. The current model is about 9.5 MB.
