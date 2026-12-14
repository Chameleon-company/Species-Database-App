# SDA Backend API Reference

Flask API for the Rai Matak Species Guide. Base URL in local development is `http://localhost:5000`.

The new Hono API in `apps/api` runs at `http://127.0.0.1:3000` in local development.
It serves `/api/health` and `/health`.
It also serves the [read routes](#read-routes-on-the-hono-api) and the [write routes](#write-routes-on-the-hono-api).
It also serves the [image link check and the privacy page](#image-link-check-and-privacy-page-on-the-hono-api).
It also serves [field sign-in](#field-sign-in-on-the-hono-api).
Every other route is on Flask only.

This document describes the API as it stands on the `backend` branch, which is `master` plus the six features listed under [Recent additions](#recent-additions).

## Authentication

Admin endpoints expect a session access token in the `Authorization` header, sent raw (no `Bearer` prefix):

```
Authorization: <access_token>
```

Get one from `POST /api/auth/admin-login` or `POST /api/auth/google-admin`. Tokens are short-lived; refresh with `POST /api/auth/admin-refresh`. Only one session per admin is valid at a time, so a new login revokes the previous session with reason `new_login` and the old token starts returning 401.

The **Auth** column below means:

| Value | Meaning |
|---|---|
| **Admin** | Valid admin session token required (`get_admin_user`) |
| **Public** | No authentication performed |
| **Field token** | A token from the Hono `POST /api/auth/login`, sent as `Authorization: Bearer <token>` |

> **Note:** this table records how the API actually behaves. The admin checks added in SDA-S04 are listed route by route in [admin-route-audit.md](admin-route-audit.md). What is still open is under [Known gaps](#known-gaps).

---

## Authentication endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | Public | Field-user login |
| GET | `/api/auth/user-state` | Field token | Hono only. See [field sign-in](#field-sign-in-on-the-hono-api) |
| POST | `/api/auth/logout` | Field token | Hono only. Ends the field session of the token |
| POST | `/api/auth/admin-login` | Public | Admin login with credentials; issues access + refresh tokens |
| POST | `/api/auth/google-admin` | Public | Admin login via Google ID token |
| POST | `/api/auth/admin-logout` | Token in header | Revokes the current admin session |
| POST | `/api/auth/admin-refresh` | Refresh token in body | Rotates the refresh token and issues a new access token |
| GET | `/api/admin/session-audit` | Admin | Audit history for the calling admin's own sessions |

## Species

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/bundle` | Public | Full species bundle for initial offline sync |
| GET | `/api/species/changes` | Public | Changelog entries for incremental sync |
| GET | `/api/species/incremental` | Public | Species rows changed since a given version, and the ids of deleted species |
| GET | `/api/species/search` | Public | **New.** Search by common or scientific name |
| GET | `/api/species/<species_id>` | Admin | Single species record |
| POST | `/species` | Admin | Create a species |
| PUT | `/api/species/<species_id>` | Admin | Update a species |
| DELETE | `/api/species/<species_id>` | Admin | Delete a species. Deletes the Tetum row, then the English row. Media rows follow only when the database has the foreign key of `TableSchema.sql` |
| PUT | `/api/species/<species_id>/english` | Admin | Update the English record only |
| PUT | `/api/species/<species_id>/tetum` | Admin | Update the Tetum record only |
| POST | `/upload-species` | Admin | Bulk upload species from a spreadsheet. Each row goes into `species_en`, then into `species_tet` with the same `species_id`. Stops at the first failing row, keeps the rows before it, and returns HTTP 500 with `error`, `rows_inserted` and `english_only` (English rows that could not be removed) |
| POST | `/audit-species` | Admin | Validate a spreadsheet without importing |

### `GET /api/species/search`

Case-insensitive substring match against `common_name` and `scientific_name`.

```
GET /api/species/search?q=acacia
```

| Parameter | Required | Notes |
|---|---|---|
| `q` | yes | 1-100 characters. Longer is rejected with 400 |

Returns at most **50** rows.

```json
[
  { "species_id": 12, "common_name": "Ai-kamii", "scientific_name": "Casuarina equisetifolia" }
]
```

| Status | Meaning |
|---|---|
| 200 | Results (possibly an empty array) |
| 400 | `q` missing, empty, or longer than 100 characters |

The query is passed to PostgREST as a quoted literal, so `,` `.` and `*` in the query are treated as text rather than filter syntax.

## Media

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/upload-media` | Admin | Register a media item (metadata only) |
| GET | `/upload-media` | Admin | List media |
| PUT | `/upload-media/<media_id>` | Admin | Update a media record |
| DELETE | `/upload-media/<media_id>` | Admin | Delete a media record |

Media URLs supplied to `/upload-media` are validated: the URL must be `http`/`https`, must resolve to a public address, must return 200 to a `HEAD` request without redirecting, and must have a `Content-Type` matching the declared `media_type`.

### Species videos

Seed-germination videos for a species. Files live in external storage (Google Drive, S3); only the link and metadata are stored.

`download_link` and `streaming_link` are checked before they are stored: http or https only, and the hostname must resolve entirely to public addresses. A link pointing at loopback, a private range or the cloud metadata service is refused with a 400. No request is made to the URL itself, unlike `/upload-media`, because these are share pages rather than direct video files and would not return a `video/*` content type.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/species/<species_id>/videos` | Admin | Register a video against a species |
| GET | `/api/species/<species_id>/videos` | Public | List a species' videos, used by the field app |
| PUT | `/api/media/videos/<media_id>` | Admin | Update link or alt text |
| DELETE | `/api/media/videos/<media_id>` | Admin | Remove the video record |

**`POST /api/species/<species_id>/videos`**

```json
{
  "download_link": "https://storage.example.org/germination/tectona.mp4",
  "streaming_link": "https://storage.example.org/germination/tectona.m3u8",
  "alt_text": "Teak seed germination, days 1-21"
}
```

`streaming_link` defaults to `download_link`. `alt_text` defaults to empty.

| Status | Meaning |
|---|---|
| 201 | Created; returns `media_id` |
| 400 | Missing body or missing `download_link` |
| 401/403 | Not an authenticated admin |
| 404 | Species does not exist |
| 409 | That `download_link` is already registered for this species |

**`GET /api/species/<species_id>/videos`**

```json
{
  "species_id": 12,
  "videos": [
    {
      "media_id": 88,
      "species_id": 12,
      "species_name": "Tectona grandis",
      "download_link": "https://storage.example.org/germination/tectona.mp4",
      "streaming_link": "https://storage.example.org/germination/tectona.m3u8",
      "alt_text": "Teak seed germination, days 1-21",
      "storage_version": 1
    }
  ]
}
```

Returns 404 if the species does not exist, and `"videos": []` if it exists but has none.

**`PUT /api/media/videos/<media_id>`** accepts any of `download_link`, `streaming_link`, `alt_text`. Changing either link increments `storage_version`, which is the signal offline devices use to re-download the file. Returns 400 if the target record is not a video, 404 if it does not exist.

**`DELETE /api/media/videos/<media_id>`** removes the database record only; the file in external storage is untouched.

### `storage_version`

`media.storage_version` starts at 1 and increments whenever the stored file behind a record changes. Devices compare their cached value against the server's and re-download only when it differs, instead of re-pulling the whole media set. Added by [migration 001](../../supabase/schema/migrations/README.md).

## Users

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/users` | Admin | Create a user |
| GET | `/api/users` | Admin | List users |
| PUT | `/api/users/<user_id>` | Admin | Update a user |
| DELETE | `/api/users/<user_id>` | Admin | Delete a user |

Names are unique without case, since migration 006.
A name that another user has gets 409 `a user with this name already exists`.
This applies to `POST /api/users` and `PUT /api/users/<user_id>`.

## Analytics

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/analytics/overview` | Admin | Aggregate usage counters |
| GET | `/analytics/users` | Admin | Per-user activity |

## Utility

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/translate` | Admin | Translate text to Tetum |
| GET | `/health` | Public | **New.** Liveness and database connectivity |
| GET | `/api/health` | Public | Liveness only, returns `{"status": "ok"}`, same as the Hono API |
| GET | `/api/admin/health` | Admin | Per-table status. No screen reads it yet |

### `GET /health`

```json
{ "status": "healthy", "database": "connected" }
```

Returns 200 when a trivial query against `species_en` succeeds, and 500 with `{"status": "unhealthy", "database": "disconnected"}` when it doesn't. Failure detail goes to the server log rather than the response, because the endpoint is unauthenticated. `docker compose` uses this for its healthcheck.

Not to be confused with `/api/health`, which only returns `{"status": "ok"}`, or `/api/admin/health`, which checks every table and needs an admin session. All three routes are live. The handler behind `/health` is `basic_health_check`, renamed during the sync because Flask will not register two view functions under the same name.

---

## Request timing

Every request is timed by a `before_request`/`after_request` pair and logged as:

```
GET /api/species/search 200 0.04s
```

---

## Read routes on the Hono API

`apps/api` serves these routes.
Flask serves them too, and the admin and the field apps call Flask.

| Method | Path | Auth |
|---|---|---|
| GET | `/api/bundle` | Public |
| GET | `/api/species/changes` | Public |
| GET | `/api/species/incremental` | Public |
| GET | `/upload-media` | Admin |

For the same database, each answer is the same as the Flask answer, with these differences:

- `/api/bundle` and `/upload-media` return every row.
  Flask stops at the PostgREST row limit (`db.max_rows`) and sends no error.
  The local stack has a limit of 1000.
  With 1001 species, Flask returns 1000.
  On 2026-11-30 the public production bundle had 27 species in each language and 113 media rows.
  The limit of the hosted project was not checked.
- `/api/bundle` and `/api/species/incremental` read one snapshot.
  A write during a request cannot mix old and new rows.
- A database error is `500` with `{"error": "internal server error", "type": "APIError"}`.
  The log has the cause.
  Flask puts the database message in `error`.
- `since_version` takes ASCII digits only.
  Flask also takes other Unicode digits.
  A value outside the `integer` range is `500` on both.
  More than 4300 digits is `400` on Flask and `500` here.
  Behind gunicorn, gunicorn refuses a request line that is too long, with its own text.
- The row order of `/api/species/incremental` is the database planner's choice on both.
  The two can order the same rows differently.
  The field app stores each row by its id.
- `POST /upload-media` is not on the Hono API, which answers `405`.
- `405` carries an `Allow` header.
  Flask sends none.
- A path that starts with `//` is `404`.
  Flask answers the route.
- A path with `//` inside, such as `/api//bundle`, is `404`.
  Flask redirects with `308` to the path with one slash.
- CORS allows the exact origins in `CORS_ORIGINS`.
  It ignores case and treats every entry as text.
  Flask reads an entry with regex characters, such as `*`, as a pattern.
  Every answer carries `Vary: Origin`.
  A request with no `Origin` gets no other CORS header.
- A preflight from an allowed origin is `204` with the full list of methods and headers.
  Flask answers `200` for a route.
  For an unknown path, Flask answers `404`, and this API answers `204` to an allowed origin.
  Any other preflight on an unknown path is `404` on both.

`/api/bundle` keeps the newest bundle in memory (SDA-B10), and Flask has no such cache.
Each call costs one `max(version)` query on one of the 5 pool connections.
Only a changelog version the API has not seen reads all three tables, in one transaction.
Requests that arrive together after a change share that one read.
Every change to species or media raises the version in the same transaction (SDA-A12), so the next call after a change reads the rows again.
The cache holds one bundle, so its memory stays at the size of one bundle.
`/health` uses the same pool.

The cache is correct only while the six sync triggers of migration 004 exist and are enabled, because they raise the version.
So the Hono `/health` checks them, in one `pg_trigger` query that runs beside the `species_en` read, inside the same 3 seconds.
When one is missing or disabled, `/health` answers `503` with `{"status": "unhealthy", "database": "connected", "sync_triggers": "missing"}`, and Render stops sending traffic to that instance.
When the database does not answer, it is still `500` with `{"status": "unhealthy", "database": "disconnected"}`.
The log names the missing triggers, and the answer does not.

The answer carries `ETag: W/"v<version>"` and `Cache-Control: no-cache`.
`no-cache` lets a client keep the bundle but makes it ask first.
A request with a matching `If-None-Match` gets `304` with no body, and the API reads no table for it.
A weak and a strong tag with the same text match, and `*` matches any tag.
A browser sends `If-None-Match` by itself.
A client that stores the bundle in its own storage must save the `ETag` and send it back.
A cross-origin script can read the `ETag` header only if the API lists it in `Access-Control-Expose-Headers`.
The API lists it for every allowed origin, on the `200` and on the `304`.
The body has `version`, the same number as in the tag, so a client without header access can read it there.

Two more points for a client of these routes:

- The `400` text of `/api/species/incremental` is `sicne_version required`, with the typo.
  A client can match it.
- A valid Flask admin token does not work here, because the Hono API checks no admin session.
  It answers `401` with `invalid token`.

Every admin route on the Hono API goes through `requireAdmin` in `apps/api/src/require-admin.ts`.
It refuses each request with `401`, and the error is `missing admin token` or `invalid token`.
No token opens it.

## Write routes on the Hono API

`apps/api` serves these routes.
Flask serves them too, and the admin calls Flask.

| Method | Path | Auth |
|---|---|---|
| POST | `/species` | Admin |
| PUT | `/api/species/<species_id>` | Admin |
| DELETE | `/api/species/<species_id>` | Admin |
| POST | `/upload-media/file` | Admin |
| PUT | `/upload-media/<media_id>` | Admin |
| DELETE | `/upload-media/<media_id>` | Admin |

The other write routes of Flask are not on the Hono API.

Each route goes through `requireAdmin` before it reads a body.
A write uses one transaction.
It first locks `changelog` in `EXCLUSIVE` mode, as the changelog trigger of SDA-A12 (PR 280, migration 004) does.
Writes run one at a time, also a write that changes nothing.
A write that waits more than 10 seconds for the lock is `500` and stores nothing.
A write that waits holds one of the 5 pool connections that the reads and `/health` share.
A trigger never waits for a row lock of another write from this API.
A write that Flask or the dashboard runs takes the row lock first.
One side of such a pair can end with a deadlock error.
The Hono API then answers `500` and stores nothing.
The API writes no changelog rows.
Without that trigger, a phone does not see a change that this API makes.
The write routes do not check for it, but `/health` does: it answers `503` while one of the six triggers is missing or disabled.
Send no traffic to these routes before the database has it.

### Storage for uploads

The upload sends the file to Supabase Storage at `SUPABASE_URL` with `SUPABASE_KEY`.
`SUPABASE_PUBLIC_URL` builds the stored links and defaults to `SUPABASE_URL`.
The key goes to that host only, and a redirect is an error.
An upload ends after 60 seconds and a removal after 10.
The server starts without these variables, and then the upload answers `503`.
A value that is not valid, also of `SUPABASE_PUBLIC_URL`, does the same.
The log says so when the server starts.

### How a file is checked

- A request over 50 MB plus 64 KB is refused before the whole body is in memory, with `413`.
  A smaller request is held in memory until it is stored.
- One upload runs at a time, and the next one waits.
  A request that waits is not read.
- A file over 10 MB for an image, or 50 MB for a video, is `413`.
- The type comes from the content, never from the name, and must match `media_type`.
- An image of more than 40 million pixels is `413`.
- PNG needs every chunk up to IEND whole, with its checksum.
- JPEG needs a frame header in its segments.
- GIF needs a first frame.
- WEBP needs every chunk and frame whole.
- No pixel is decoded.
- The stored name is random, in the folder of the species name.
- When the row cannot be written, the stored file is removed.
  When the result of the commit is not known, it stays if a row has its link.

A file that differs from the Flask check:

| File | Flask | Hono API |
|---|---|---|
| Another format that Pillow reads, such as PPM, TGA, PCX, DDS or ICNS | `415` | `400` |
| A damaged JPEG whose broken part is not in a segment the check reads | `400` | accepted |
| A damaged animated WEBP with a wrong frame header | accepted | `400` |
| A damaged WEBP whose flags or sizes are wrong | `400` | accepted |

BMP, TIFF, ICO, JPEG 2000, PSD and AVIF images are `415` on both.

### Differences from Flask

- A body that is not a JSON object, or has another `Content-Type`, is `400` with `missing Json body`.
  Flask answers `400`, `415` or `500`.
  `missing JSON body` is the text for `/upload-media/<media_id>`.
- A body sent as JSON that is over 1 MB is `413` with `the JSON body is too large`.
  A large array or broken JSON is also `413`.
  A body with another Content-Type stays `400` at any size, and the API reads none of it.
  A Content-Length over 1 MB is refused before the API reads the body.
  In all other cases, the API stops reading once the body passes 1 MB.
  Flask reads a body of any size.
- `POST /species` with a missing field is `400` with the field names.
  Flask answers `500`.
  `definition` and `definition_tetum` are optional on both.
- A field that is not text, and a `null` in a mandatory field, is `400`.
  Flask writes the value or answers `500`.
- `PUT /api/species/<species_id>` checks both languages before it writes.
  Flask writes English first, then answers `400` without Tetum.
- A species that does not exist is `404` on `PUT` and `DELETE`.
  A species without a Tetum row is `404` on `PUT`, and nothing is written.
  Flask answers `200` for both.
- `DELETE /api/species/<species_id>` removes the media rows, the Tetum row and the English row in one transaction.
  Flask removes the two species rows, and the database must remove the media rows by a cascade.
  A database without the foreign key of `TableSchema.sql` keeps the media rows then.
  Stored files stay on both.
- `PUT /upload-media/<media_id>` on an id that does not exist is always `404`.
  Flask answers `200` when the body has no link.
- `media_type` must be `image` or `video`.
  A `null` or wrong value is `400`.
- `storage_version` rises when the sent link differs from the stored link.
  Flask raises it for every body that has `download_link`.
- `species_name` has no wildcards.
  `%`, `_` and `*` match themselves, and a name that matches nothing is `400`.
- The folder of a stored file has no empty part when the species name has no safe characters.
  Flask puts an empty folder in `path` and stores the file in `Photos/`.
- A Unicode surrogate without its pair is `400` in a text field.
- A species text that is too long is `400`.
  A NUL character is `400` in every text field.
  An id outside the `integer` range is `404`.
  Flask answers `500` with the database message.
- A new scientific name in `PUT /api/species/<species_id>` also goes to the media rows of the species.
  Flask keeps the old name there, and the admin then cannot edit those rows.
- A species name that another species has, without case, is `409` on `POST`, and on `PUT` when the name changes.
  Flask compares with case on `POST`, and stores the name twice on `PUT`.
- A mandatory field with only spaces is `400` on `POST`.
  Flask stores it.
- An empty or blank English scientific name is `400` on `PUT`.
  Flask stores it, and both store any other blank field there.
- `PUT /upload-media/<media_id>` stores the name that the species has.
  Flask stores the text of the request, which can differ in case.
- A multipart body that ends before its Content-Length is not stored.
  Flask stores it when the form was whole.
- A chunked body over the request limit is `413` with `the file is too large`.
  Flask reads it and answers with the limit of the media type.

## Image link check and privacy page on the Hono API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/resolve-image?url=<url>` | Admin | Finds the image behind a link |
| GET | `/privacy` | Public | The privacy policy page |

For an image link, `/api/resolve-image` returns the link.
For a page, it returns the first image link that it finds for these keys, in this order:

1. `og:image:secure_url`
2. `og:image:url`
3. `og:image`
4. `twitter:image:src`
5. `twitter:image`

A meta tag can give the key in its `property` or its `name` attribute.
A `property` can hold several keys, separated by whitespace after decoding, as RDFa allows.
A `name` holds one key, as in HTML.
metascraper matches each attribute as one key.
The API skips a tag whose `content` is blank after decoding.
The key order follows the meta keys of `metascraper-image`.
The API does not read JSON-LD or `<img>` tags, as metascraper does after the meta keys.

`apps/api/src/resolve-image.ts` holds the image check.
It asks DNS directly for the A and AAAA addresses of a host.
Each lookup reads the name servers of the system again.
The lookup does not use the libuv thread pool.
Each query stops after 2 tries of 2 seconds for each name server.
The 6 second request limit cancels the queries of a call that waits longer.
The lookup does not read `/etc/hosts`.
When the A or the AAAA query fails, the lookup uses the addresses of the other query.
It fetches only http and https URLs.
It fetches only from a host whose every address from DNS is public.
The socket connects to the same addresses that the check passed.
A DNS change between the check and the request thus cannot reach a private address.
Node skips a custom DNS lookup for an IP address in the URL.
The check tests such an address before the request.
The check runs again for each redirect.
The API makes at most 5 requests for one call.
The image URL in a page passes the same check.

An IPv4 address is public when it is outside the IANA special-purpose blocks.
Multicast and `240.0.0.0/4` are not public.
An IPv6 address is public when it is in `2000::/3`.
`2001::/23`, `2001:db8::/32`, `2002::/16` and `3fff::/20` are not public.
IPv4-mapped, NAT64, unique local and link-local IPv6 addresses are outside `2000::/3`.

Each request stops after 6 seconds.
That limit covers the response body and the check of the page image.
One call makes up to 5 requests, and can thus take up to 30 seconds.
The route has no limit on calls at the same time, as on Flask.
Only an admin can call it.
`apps/api/test/read-routes.test.ts` checks that the route answers `401` without an admin session.
On a stop signal, `server.ts` waits 10 seconds for open requests.
A call that is still open then gets a closed connection, not a `502`.

`apps/api/src/privacy.html` is the one copy of the privacy page.
Flask serves the same file until SDA-B08 removes Flask.
The formatter skips the file.
Both APIs thus send the same body, but not the same headers.
The Hono API reads the file once, at start.
The legacy field app links to `/privacy` on the Flask host.
The links are fixed in `apps/field-legacy/login.html` and `apps/field-legacy/login_tetum.html`.
They do not use the API address in `scripts/config.js`.
SDA-B07 must change these two links when it moves the API address.
`apps/android/capacitor.config.ts` builds the Android app from `apps/field-legacy`.
An Android build that a user installed keeps the Flask link until the user installs a new build.
SDA-B08 must keep this in mind before it removes the Flask host.

### Differences from Flask

- Each request stops after 6 seconds, from the request to the end of the checks.
  Flask has a 6 second limit to connect and a 6 second limit for each read.
- The API reads a page up to 1 MB, and searches only that part.
  Flask reads all of the page.
- The API finds the meta tags with a scan that takes a time in proportion to the page size.
  The Flask regular expressions can run for minutes on a hostile page.
- A failed request is `502` with `failed to fetch url`.
  Flask adds the exception text.
- The API reads the media type of the response without case, as RFC 9110 says.
  Flask takes a response as an image only when its `Content-Type` starts with `image/` in lower case.
- A response with a status of 400 or more is `502` with `failed to fetch url`.
  Flask uses the error page, and can return the image of that page.
- The API drops a user name and password from the URL.
  Flask sends them to the host.
- The API decodes the five XML entities, such as `&amp;`, and numeric references in the page image link.
  It also decodes the HTML upper-case forms `&AMP;`, `&QUOT;`, `&LT;` and `&GT;`.
  It does not decode other named references, such as `&nbsp;`.
  It decodes a numeric reference without a `;`, as HTML does.
  It decodes a named reference without a `;`, such as `&amp`, only when no `=`, letter or digit follows.
  A reference from `&#128;` to `&#159;` stays a control character, and does not map to windows-1252.
  Flask returns the link as the page has it.
- The API trims the controls and spaces from U+0000 to U+0020 at both ends of the link.
  It skips a link that is blank after it decodes and trims it.
  Flask returns the link as the page has it, also when it is blank.
- The API reads the attributes of a meta tag as HTML does.
  A quoted value can hold `>`, and the value can be without quotes.
  Text inside the value of one attribute is not a second attribute.
  The API reads the attributes of every start tag and end tag.
  A `<` in a quoted value does not start a tag.
  It skips comments, bogus comments such as `<!DOCTYPE>`, and the content of raw text elements such as `script`, `style` and `title`.
  It reads the content of `noscript` as markup, as a crawler that does not run scripts does.
  It stops at a comment, tag or raw text element that does not end, as HTML does.
  For example, the rest of the page after an unclosed `<!--` is a comment.
  It does not know that a `title` inside `svg` is not a raw text element.
  Flask uses regular expressions, which can take `data-content` for `content`.
- The API reads more image keys, and reads each key from `property` or `name`.
  Flask reads only `og:image` from `property` and `twitter:image` from `name`.
  The API decodes character references in `property` and `name` before it matches a key.
  It decodes the same references as in the link, and not `&colon;` or other named references.
  It matches each whitespace-separated word of `property`, as RDFa allows several keys there.
  Flask matches a key without case, but does not decode references or split words.
  For example, Flask finds no image on a page that has only `<meta name="og:image">`.
- The API refuses some addresses that Flask allows.
  Examples are `100.64.0.0/10`, `192.88.99.0/24` and IPv6 addresses outside `2000::/3`, such as `fec0::/10`.
- The API does not read `/etc/hosts`.
  Flask asks the operating system, which reads it.
- `resolved_url` is the URL in its normal form.
  For example, it has a `/` after the host.
- A redirect to a private address on the fifth request is `502` with `too many redirects`.
  Flask answers `400`, because it checks the address before it counts the request.
- A host that does not resolve is `400` with `url points to a disallowed destination`, as on Flask.
- A DNS server that fails or does not answer gives `502` with `failed to fetch url`.
  This applies only when the other query gives no address.
  A DNS query that throws counts as a failed query.
  A malformed host name, such as `a..b.example`, gives `400`.
  Flask gives `400` with `url points to a disallowed destination`.

## Field sign-in on the Hono API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | Public | Signs in a field user and returns a token |
| GET | `/api/auth/user-state` | Field token | Returns the caller's state and renews the token |
| POST | `/api/auth/logout` | Field token | Ends the session of the token |

The field app sends the token as `Authorization: Bearer <token>`.
Every answer under `/api/auth/` has `Cache-Control: no-store`.
The routes need migration 006, see "Applying 006" in the [migrations README](../../supabase/schema/migrations/README.md).

### `POST /api/auth/login`

The body is `{"name": "...", "password": "..."}`.

| Status | Body | When |
|---|---|---|
| 200 | `{"user_id", "role", "token", "expires_at"}` | The name and the password match an active account |
| 400 | `{"error": "name and password required"}` | The name or the password is missing, empty or not a string. Also for a NUL character, a lone surrogate, a body that is not JSON, or no `Content-Type: application/json` |
| 401 | `{"error": "invalid credentials"}` | Wrong name, wrong password, disabled account, or an account with no password. Also for a name over 100 characters or a password over 1024 |
| 429 | `{"error": "too many failed sign-ins, try again later"}` | The name reached the wrong-password limit. `Retry-After` gives the seconds to wait |
| 413 | `{"error": "the JSON body is too large"}` | The body is over 1 MB |
| 503 | `{"error": "sign-in is busy, try again later"}` | 8 password checks are in progress. `Retry-After` is 1. It counts no attempt |

- The token is 43 base64url characters.
  The API stores only its SHA-256.
  The API cannot show the token again.
- `expires_at` is an ISO 8601 time, 60 days after the sign-in.
- Names match with case, as on Flask.
  Migration 006 refuses two names that differ only in case.
- Each user keeps at most 10 sessions.
  A sign-in deletes the user's expired sessions, then the sessions that expire first.
- Each request that reaches the password check runs one bcrypt compare, also for a name that does not exist.
  The answer time does not show which names exist.
- The API runs one bcrypt compare at a time.
  A compare takes about 190 ms on a laptop.
  It gives the event loop back at least every 100 ms, as `bcryptjs` does.
- A password change, a disable or a delete during the check gives 401 and opens no session.
- The answer gives the role as it is when the session opens.

### `GET /api/auth/user-state`

| Status | Body | When |
|---|---|---|
| 200 | `{"user_id", "role", "is_active": true, "expires_at"}` | The token is valid and the account is active. `expires_at` moves to 60 days from now |
| 401 | `{"error": "missing token"}` | No `Authorization` header |
| 401 | `{"error": "invalid token"}` | The header is not `Bearer` and a token in the issued form, or the token is unknown or expired. An expired token is deleted |
| 401 | `{"error": "account disabled"}` | The account is disabled but still holds this session. The API deletes every session of the account |
| 403 | `{"error": "the token belongs to another user"}` | `?user_id=` is given and names another user |

`?user_id=` is optional.
The token alone names the caller.

### `POST /api/auth/logout`

| Status | Body | When |
|---|---|---|
| 200 | `{"signed_out": true}` | The session of the token is deleted. An unknown token gets the same answer |
| 401 | `{"error": "missing token"}` or `{"error": "invalid token"}` | No header, or a header that is not `Bearer` and a token in the issued form |

### How a session ends

- The field app calls `logout`.
- Nobody uses the token for 60 days.
- The user signs in on an eleventh device, and this session expires first.
- An admin disables the account or changes its password.
  A trigger from migration 006 deletes every session of the account at once.
  This works for each write path, such as Flask, Hono and the SQL editor.
- An admin deletes the account.

After a disable, the next online check answers `invalid token`.
`account disabled` is a second check for a session that the trigger did not delete.
An account that an admin enables again must sign in again.

### What the field app does

1. After a sign-in, store `token` and `expires_at`.
2. Do not check `expires_at` offline.
   The session stays until an online check ends it.
3. When the phone is online, call `user-state`.
   On a 200, store the new `role` and `expires_at`.
4. On a 401, sign out and delete the token.
   On a 403, the stored `user_id` is wrong.
   Sign out and delete the token.
5. On a network error or a 5xx, keep the session and try again later.
6. On a 429 or a 503 from `login`, wait for the seconds in `Retry-After`.
7. To sign out, call `logout` when the phone is online.
   Delete the token in all cases.

### Wrong-password limit

- The API counts attempts for each name, without case, in memory.
- An attempt counts before the password check starts.
  Parallel requests cannot pass the limit.
- A successful sign-in clears the count of the name.
- After 10 attempts in 15 minutes, the name gets 429 until the 15 minutes end.
- A correct password also gets 429 while the name is blocked.
- The API holds at most 10,000 names.
  It drops ended windows first, then the oldest.
- There is no limit for each IP address.
  Render does not document a client IP header that the client cannot set.
- A restart clears the counts.
  Render runs one instance of the API.

A person who knows a name can send 10 wrong passwords every 15 minutes.
That blocks every sign-in of the name for as long as the person continues.
The user cannot sign in on a new phone, after `logout` or after the 60 days.
A session that exists already stays valid, offline and online.

A flood of sign-ins with many names gets 503 while 8 password checks are in progress.
During the flood, a real user can also get 503.

### Differences from Flask

- Flask login returns no token.
- Flask uses four answers for a failed sign-in:
  - 401 `invalid credentials` for an unknown name
  - 401 with a hint to use Google for an account with no password
  - 403 `account disabled` before the password check
  - 401 `credentials invalid` for a wrong password
- Hono gives one 401 `invalid credentials` for all four.
  The 403 on Flask shows that a disabled account exists.
- Flask uses 400 only for a missing body or a missing field.
- Flask no longer serves `user-state`.
  It read any user's state from `?user_id=` with no check.
- Flask has no field logout and no wrong-password limit.
- The new field app in `apps/field` does not use Google sign-in.
  The legacy page `apps/field-legacy/login-admin.html` calls `POST /api/auth/google-admin` on Flask.
  SDA-B05 moves admin Google sign-in to Supabase Auth, and must update that page.

## Recent additions

Six endpoints and one bug fix reached the `backend` branch but not `master`:

| Change | Origin |
|---|---|
| 4 species-video endpoints | PR #184 |
| `media.storage_version` versioning | PR #204 |
| `species_*.definition` field | PR #205 |
| Restored admin guard on `POST /upload-species` | PR #203 |
| `GET /api/species/search` | PR #219 |
| `GET /health` | PR #212 |
| Request timing middleware | PR #219 |
| Media URL validation | PR #212 |

`definition` is a bilingual free-text field on both `species_en` and `species_tet`. Both tables must be updated together or the two languages drift apart.

## Known gaps

Recorded so they are not mistaken for intended behaviour. All of these exist on `master` today and are **not** introduced by the pending merge:

- **`POST /api/auth/login` on Flask has no wrong-password limit.**
  The Hono route has one, see [field sign-in](#field-sign-in-on-the-hono-api).
  The legacy field app still signs in on Flask.

## Related

- [`supabase/schema/migrations/README.md`](../../supabase/schema/migrations/README.md), schema change process
- [`services/flask-api/tests/test_merge_readiness.py`](../../services/flask-api/tests/test_merge_readiness.py), offline test suite
- [`admin-route-audit.md`](admin-route-audit.md), who can call each Flask route and why (SDA-S04)
