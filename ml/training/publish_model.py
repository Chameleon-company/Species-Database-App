"""Publish a LiteRT model and its labels as one release for the field app (SDA-B21).

The script:
  1. Hashes the .tflite file and reads class_labels.txt (``index:label``, as
     train.py writes it, in the model's output order).
  2. Refuses the release when the number of labels is not the size of the
     model output.
  3. Maps every label to its species_id in the target database, by scientific
     name. ``Tectona_Grandis`` matches ``Tectona grandis``.
  4. Uploads the file to the public ``models`` bucket as ``<sha256>.tflite``.
     A new model always gets a new name, so a cached old file never hides it.
  5. Downloads it again from the public URL, as a phone will, and checks the
     hash and size.
  6. Adds the ``model_releases`` row. The database trigger writes the changelog
     row, so the bundle version and its ETag change and phones fetch the model
     on their next sync.

The row is added last, so a release never points at a file that is missing.
If a later step fails, the uploaded file stays in the bucket, which is
harmless: it is named by its hash and nothing points at it.

Environment (never printed):
  SUPABASE_URL         the target project, for example http://127.0.0.1:54321
  SUPABASE_KEY         a service_role or sb_secret_ key for that project
  SUPABASE_PUBLIC_URL  optional base of the public file URL, defaults to SUPABASE_URL

Run it on dev first, then on prod. ``--expect-host`` must name the host of
SUPABASE_URL, so a shell that still points at prod cannot publish by mistake.

Example, local stack, from the repo root:
  python ml/training/publish_model.py --version 2026.12.1 --expect-host 127.0.0.1 --dry-run
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Sequence
from urllib.parse import quote, urlparse

import requests

HERE = Path(__file__).resolve().parent
DEFAULT_MODEL = HERE / "species_detector_mobilenetv2.tflite"
DEFAULT_LABELS = HERE / "class_labels.txt"

BUCKET = "models"
# The same rule as the CHECK constraint model_releases_version_check.
VERSION_PATTERN = re.compile(r"^[0-9A-Za-z._-]{1,64}$")
# 50 MiB, the Free plan's largest file and the bucket's limit.
MAX_FILE_BYTES = 50 * 1024 * 1024
TIMEOUT_SECONDS = 30
UPLOAD_TIMEOUT_SECONDS = 120
CHUNK_BYTES = 1024 * 1024


class PublishError(RuntimeError):
    """A release that must not go up. The message says why."""


@dataclass(frozen=True)
class ModelFile:
    path: Path
    sha256: str
    size_bytes: int


def digest(path: Path) -> ModelFile:
    """Hash the file in chunks, so a large model never sits in memory twice."""
    sha = hashlib.sha256()
    size = 0
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(CHUNK_BYTES), b""):
            sha.update(chunk)
            size += len(chunk)
    if size == 0:
        raise PublishError(f"{path.name} is empty.")
    if size > MAX_FILE_BYTES:
        raise PublishError(f"{path.name} is {size} bytes, over the 50 MiB bucket limit.")
    return ModelFile(path=path, sha256=sha.hexdigest(), size_bytes=size)


def parse_labels(text: str) -> list[str]:
    """Read ``index:label`` lines into a list where the position is the class index.

    The same rules as ``load_labels`` in services/flask-api/ai_service.py: blank
    lines are skipped, and the indices must run 0, 1, 2 ... with no gap or repeat.
    """
    indexed: dict[int, str] = {}
    for line_number, raw_line in enumerate(text.splitlines(), start=1):
        line = raw_line.strip()
        if not line:
            continue
        raw_index, separator, raw_label = line.partition(":")
        label = raw_label.strip()
        if not separator or not raw_index.strip().isdigit() or not label:
            raise PublishError(f"Label line {line_number} is not 'index:label': {line!r}")
        index = int(raw_index)
        if index in indexed:
            raise PublishError(f"Class index {index} appears twice in the label file.")
        indexed[index] = label
    if not indexed or sorted(indexed) != list(range(len(indexed))):
        raise PublishError("Label indices must start at 0 and have no gaps.")
    return [indexed[index] for index in range(len(indexed))]


def model_output_size(path: Path) -> int:
    """The number of classes the model outputs, read by the LiteRT interpreter.

    ai-edge-litert is what the API and the phone run. TensorFlow, which
    ml/training/requirements.txt installs, has the same interpreter.
    """
    try:
        from ai_edge_litert.interpreter import Interpreter
    except ImportError:
        try:
            from tensorflow.lite import Interpreter  # type: ignore[no-redef]
        except ImportError as exc:
            raise PublishError(
                "Install ai-edge-litert or tensorflow to read the model output size."
            ) from exc
    interpreter = Interpreter(model_path=str(path))
    interpreter.allocate_tensors()
    return int(interpreter.get_output_details()[0]["shape"][-1])


def check_label_count(labels: Sequence[str], output_size: int) -> None:
    """Refuse a model and label file that do not belong together."""
    if len(labels) != output_size:
        raise PublishError(
            f"The model outputs {output_size} classes but the label file has {len(labels)} labels."
        )


def normalise_name(name: str) -> str:
    """Compare scientific names without case, underscores or repeated spaces."""
    return " ".join(name.replace("_", " ").split()).casefold()


def map_labels(labels: Sequence[str], species: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Turn each label into ``{class_index, species_id, scientific_name}``, in output order.

    ``species`` is the ``species_en`` rows of the target database. Every label
    must match exactly one species, or nothing is published.
    """
    by_name: dict[str, list[dict[str, Any]]] = {}
    for row in species:
        by_name.setdefault(normalise_name(str(row["scientific_name"])), []).append(row)

    mapped: list[dict[str, Any]] = []
    missing: list[str] = []
    for class_index, label in enumerate(labels):
        matches = by_name.get(normalise_name(label), [])
        if len(matches) > 1:
            ids = ", ".join(str(row["species_id"]) for row in matches)
            raise PublishError(f"Label {label!r} matches more than one species ({ids}).")
        if not matches:
            missing.append(label)
            continue
        mapped.append(
            {
                "class_index": class_index,
                "species_id": int(matches[0]["species_id"]),
                "scientific_name": str(matches[0]["scientific_name"]),
            }
        )
    if missing:
        raise PublishError(
            "No species in the target database for: "
            + ", ".join(missing)
            + ". Add the species first, or fix the label."
        )
    return mapped


def public_url(base: str, sha256: str) -> str:
    return f"{base.rstrip('/')}/storage/v1/object/public/{BUCKET}/{sha256}.tflite"


def host_of(url: str) -> str:
    return urlparse(url).hostname or ""


class Supabase:
    """The few REST calls the script needs. The key goes to SUPABASE_URL only."""

    def __init__(self, url: str, key: str, session: requests.Session | None = None) -> None:
        self.url = url.rstrip("/")
        self.session = session or requests.Session()
        self.session.headers.update({"apikey": key, "Authorization": f"Bearer {key}"})

    def _check(self, response: requests.Response, what: str) -> requests.Response:
        if not response.ok:
            raise PublishError(f"{what} failed with {response.status_code}: {response.text[:300]}")
        return response

    def species(self) -> list[dict[str, Any]]:
        response = self.session.get(
            f"{self.url}/rest/v1/species_en",
            params={"select": "species_id,scientific_name"},
            timeout=TIMEOUT_SECONDS,
            allow_redirects=False,
        )
        return list(self._check(response, "Reading species_en").json())

    def version_taken(self, version: str) -> bool:
        response = self.session.get(
            f"{self.url}/rest/v1/model_releases",
            params={"select": "release_id", "version": f"eq.{version}"},
            timeout=TIMEOUT_SECONDS,
            allow_redirects=False,
        )
        return bool(self._check(response, "Reading model_releases").json())

    def upload(self, model: ModelFile) -> bool:
        """Upload the file. False when a file with this hash is already there."""
        with model.path.open("rb") as body:
            response = self.session.post(
                f"{self.url}/storage/v1/object/{BUCKET}/{quote(model.sha256)}.tflite",
                data=body,
                headers={
                    "Content-Type": "application/octet-stream",
                    "x-upsert": "false",
                    # The name is the hash, so the content behind a URL never changes.
                    "cache-control": "max-age=31536000",
                },
                timeout=UPLOAD_TIMEOUT_SECONDS,
                allow_redirects=False,
            )
        # Storage answers 400 or 409 with "Duplicate" for a name that exists.
        # Same name means same hash, so it is the same file. The download check
        # below proves it.
        if response.status_code in (400, 409) and "Duplicate" in response.text:
            return False
        self._check(response, "Uploading the model")
        return True

    def insert_release(self, row: dict[str, Any]) -> dict[str, Any]:
        response = self.session.post(
            f"{self.url}/rest/v1/model_releases",
            data=json.dumps(row),
            headers={"Content-Type": "application/json", "Prefer": "return=representation"},
            timeout=TIMEOUT_SECONDS,
            allow_redirects=False,
        )
        return dict(self._check(response, "Adding the release row").json()[0])


def verify_download(
    url: str, model: ModelFile, get: Callable[..., requests.Response] = requests.get
) -> None:
    """Download the file from its public URL with no key, as a phone does, and compare."""
    sha = hashlib.sha256()
    size = 0
    with get(url, stream=True, timeout=UPLOAD_TIMEOUT_SECONDS) as response:
        if not response.ok:
            raise PublishError(f"The public URL answered {response.status_code}: {url}")
        for chunk in response.iter_content(CHUNK_BYTES):
            sha.update(chunk)
            size += len(chunk)
    if sha.hexdigest() != model.sha256 or size != model.size_bytes:
        raise PublishError(f"The file at {url} does not match the local model.")


def release_row(version: str, url: str, model: ModelFile, labels: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "version": version,
        "file_url": url,
        "sha256": model.sha256,
        "size_bytes": model.size_bytes,
        "num_classes": len(labels),
        "labels": labels,
    }


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", required=True, help="release name, for example 2026.12.1")
    parser.add_argument("--expect-host", required=True, help="host of SUPABASE_URL, as a safety check")
    parser.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    parser.add_argument("--labels", type=Path, default=DEFAULT_LABELS)
    parser.add_argument("--dry-run", action="store_true", help="check everything, upload nothing")
    return parser.parse_args(argv)


def publish(args: argparse.Namespace, env: dict[str, str], client: Supabase | None = None) -> dict[str, Any]:
    """Run every check, then upload and add the release. Returns the row it added (or would add)."""
    if not VERSION_PATTERN.match(args.version):
        raise PublishError("--version may use letters, digits, '.', '_' and '-', at most 64.")
    url, key = env.get("SUPABASE_URL", ""), env.get("SUPABASE_KEY", "")
    if not url or not key:
        raise PublishError("Set SUPABASE_URL and SUPABASE_KEY for the target project.")
    if host_of(url) != args.expect_host:
        raise PublishError(
            f"SUPABASE_URL points at {host_of(url)!r}, not {args.expect_host!r}. Nothing was published."
        )

    # Every local check runs before the first network call.
    model = digest(args.model)
    labels = parse_labels(args.labels.read_text(encoding="utf-8"))
    check_label_count(labels, model_output_size(args.model))

    client = client or Supabase(url, key)
    mapped = map_labels(labels, client.species())
    if client.version_taken(args.version):
        raise PublishError(f"Release {args.version} already exists. Pick a new --version.")

    file_url = public_url(env.get("SUPABASE_PUBLIC_URL") or url, model.sha256)
    row = release_row(args.version, file_url, model, mapped)
    print(f"Target: {host_of(url)}")
    print(f"Model:  {model.path.name}, {model.size_bytes} bytes, sha256 {model.sha256}")
    for label in mapped:
        print(f"  class {label['class_index']}: species {label['species_id']} {label['scientific_name']}")
    if args.dry_run:
        print("Dry run: every check passed. Nothing was uploaded.")
        return row

    uploaded = client.upload(model)
    print("Uploaded." if uploaded else "A file with this hash was already in the bucket.")
    verify_download(file_url, model)
    print(f"Public download matches: {file_url}")
    added = client.insert_release(row)
    print(f"Release {added['version']} added as release_id {added['release_id']}. Phones get it on their next sync.")
    return added


def main(argv: Sequence[str] | None = None) -> int:
    try:
        publish(parse_args(argv), dict(os.environ))
    except PublishError as error:
        print(f"Not published: {error}", file=sys.stderr)
        return 1
    except requests.RequestException as error:
        # The message names the URL, never the key, which only travels in headers.
        print(f"Not published: the network request failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
