"""Tests for ml/training/publish_model.py (SDA-B21).

The script lives with the training code, but it is backend code that writes
the database and Storage, and this is the suite CI runs. No test makes a
network call: a fake client stands in for Supabase.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import sys
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "ml" / "training" / "publish_model.py"
REAL_MODEL = REPO / "ml" / "training" / "species_detector_mobilenetv2.tflite"
REAL_LABELS = REPO / "ml" / "training" / "class_labels.txt"

_spec = importlib.util.spec_from_file_location("publish_model", SCRIPT)
assert _spec and _spec.loader
publish_model = importlib.util.module_from_spec(_spec)
# dataclasses look the module up by name while the class is built.
sys.modules["publish_model"] = publish_model
_spec.loader.exec_module(publish_model)
PublishError = publish_model.PublishError

SPECIES = [
    {"species_id": 12, "scientific_name": "Casuarina equisetifolia"},
    {"species_id": 22, "scientific_name": "Swietenia macrophylla"},
    {"species_id": 2, "scientific_name": "Tectona grandis"},
    {"species_id": 5, "scientific_name": "Toona ciliata"},
]
ENV = {"SUPABASE_URL": "http://127.0.0.1:54321", "SUPABASE_KEY": "test-key"}


class FakeClient:
    """Records what the script would send. `taken` lists versions that already exist."""

    def __init__(self, species: list[dict[str, Any]] = SPECIES, taken: tuple[str, ...] = ()) -> None:
        self._species = species
        self._taken = taken
        self.uploads: list[Any] = []
        self.rows: list[dict[str, Any]] = []

    def species(self) -> list[dict[str, Any]]:
        return self._species

    def version_taken(self, version: str) -> bool:
        return version in self._taken

    def upload(self, model: Any) -> bool:
        self.uploads.append(model)
        return True

    def insert_release(self, row: dict[str, Any]) -> dict[str, Any]:
        self.rows.append(row)
        return {**row, "release_id": 1}


def args_for(tmp_path: Path, labels: str, version: str = "2026.12.1", dry_run: bool = False) -> argparse.Namespace:
    model = tmp_path / "model.tflite"
    model.write_bytes(b"model bytes")
    label_file = tmp_path / "class_labels.txt"
    label_file.write_text(labels, encoding="utf-8")
    return argparse.Namespace(
        version=version, expect_host="127.0.0.1", model=model, labels=label_file, dry_run=dry_run
    )


@pytest.fixture
def three_outputs(monkeypatch: pytest.MonkeyPatch) -> None:
    """A model that outputs 3 classes, without loading LiteRT."""
    monkeypatch.setattr(publish_model, "model_output_size", lambda _path: 3)


@pytest.fixture
def downloads_match(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    checked: list[str] = []
    monkeypatch.setattr(publish_model, "verify_download", lambda url, _model: checked.append(url))
    return checked


THREE_LABELS = "0:Casuarina_equisetifolia\n1:Swietenia_Macrophylla\n2:Tectona_Grandis\n"


# --- label file -------------------------------------------------------------

def test_labels_are_read_in_output_order() -> None:
    text = "2:c\n\n0:a\n1:b\n"
    assert publish_model.parse_labels(text) == ["a", "b", "c"]


@pytest.mark.parametrize(
    "text",
    ["", "0:a\n2:c\n", "1:a\n", "0:a\n0:b\n", "a\n", "0:\n", "-1:a\n", "x:a\n"],
    ids=["empty", "gap", "no zero", "repeat", "no index", "no label", "negative", "not a number"],
)
def test_a_broken_label_file_is_refused(text: str) -> None:
    with pytest.raises(PublishError):
        publish_model.parse_labels(text)


# --- label count check ------------------------------------------------------

def test_label_count_matching_the_output_passes() -> None:
    publish_model.check_label_count(["a", "b", "c"], 3)


@pytest.mark.parametrize("output_size", [2, 4])
def test_label_count_not_matching_the_output_is_refused(output_size: int) -> None:
    with pytest.raises(PublishError, match=f"outputs {output_size} classes but the label file has 3"):
        publish_model.check_label_count(["a", "b", "c"], output_size)


@pytest.mark.skipif(not REAL_MODEL.exists(), reason="the committed model is not in this checkout")
def test_the_committed_model_and_labels_belong_together() -> None:
    pytest.importorskip("ai_edge_litert")
    labels = publish_model.parse_labels(REAL_LABELS.read_text(encoding="utf-8"))
    assert publish_model.model_output_size(REAL_MODEL) == len(labels)


def test_publish_stops_before_any_network_call_when_the_count_is_wrong(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(publish_model, "model_output_size", lambda _path: 4)
    client = FakeClient()
    client.species = lambda: pytest.fail("read species before the label check")  # type: ignore[method-assign]
    with pytest.raises(PublishError, match="outputs 4 classes"):
        publish_model.publish(args_for(tmp_path, THREE_LABELS), ENV, client)
    assert client.uploads == [] and client.rows == []


# --- species mapping --------------------------------------------------------

def test_each_label_maps_to_a_species_id_in_output_order() -> None:
    labels = ["Casuarina_equisetifolia", "Swietenia_Macrophylla", "Tectona_Grandis"]
    assert publish_model.map_labels(labels, SPECIES) == [
        {"class_index": 0, "species_id": 12, "scientific_name": "Casuarina equisetifolia"},
        {"class_index": 1, "species_id": 22, "scientific_name": "Swietenia macrophylla"},
        {"class_index": 2, "species_id": 2, "scientific_name": "Tectona grandis"},
    ]


def test_a_label_with_no_species_is_refused_and_named() -> None:
    with pytest.raises(PublishError, match="Santalum album"):
        publish_model.map_labels(["Tectona_grandis", "Santalum album"], SPECIES)


def test_a_label_that_matches_two_species_is_refused() -> None:
    twins = SPECIES + [{"species_id": 99, "scientific_name": "tectona  GRANDIS"}]
    with pytest.raises(PublishError, match="more than one species"):
        publish_model.map_labels(["Tectona_Grandis"], twins)


# --- the whole run ----------------------------------------------------------

def test_publish_uploads_checks_the_download_then_adds_one_row(
    tmp_path: Path, three_outputs: None, downloads_match: list[str]
) -> None:
    client = FakeClient()
    args = args_for(tmp_path, THREE_LABELS)
    sha = hashlib.sha256(b"model bytes").hexdigest()

    publish_model.publish(args, ENV, client)

    url = f"http://127.0.0.1:54321/storage/v1/object/public/models/{sha}.tflite"
    assert [model.sha256 for model in client.uploads] == [sha]
    assert downloads_match == [url]
    assert client.rows == [
        {
            "version": "2026.12.1",
            "file_url": url,
            "sha256": sha,
            "size_bytes": len(b"model bytes"),
            "num_classes": 3,
            "labels": [
                {"class_index": 0, "species_id": 12, "scientific_name": "Casuarina equisetifolia"},
                {"class_index": 1, "species_id": 22, "scientific_name": "Swietenia macrophylla"},
                {"class_index": 2, "species_id": 2, "scientific_name": "Tectona grandis"},
            ],
        }
    ]


def test_the_public_url_can_use_another_base(
    tmp_path: Path, three_outputs: None, downloads_match: list[str]
) -> None:
    client = FakeClient()
    env = {**ENV, "SUPABASE_PUBLIC_URL": "http://192.168.1.20:54321/"}
    publish_model.publish(args_for(tmp_path, THREE_LABELS), env, client)
    assert client.rows[0]["file_url"].startswith("http://192.168.1.20:54321/storage/v1/object/public/models/")


def test_a_dry_run_writes_nothing(tmp_path: Path, three_outputs: None, downloads_match: list[str]) -> None:
    client = FakeClient()
    row = publish_model.publish(args_for(tmp_path, THREE_LABELS, dry_run=True), ENV, client)
    assert row["num_classes"] == 3
    assert client.uploads == [] and client.rows == [] and downloads_match == []


def test_a_version_that_exists_is_refused_before_upload(tmp_path: Path, three_outputs: None) -> None:
    client = FakeClient(taken=("2026.12.1",))
    with pytest.raises(PublishError, match="already exists"):
        publish_model.publish(args_for(tmp_path, THREE_LABELS), ENV, client)
    assert client.uploads == []


def test_the_row_is_not_added_when_the_download_does_not_match(
    tmp_path: Path, three_outputs: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    def mismatch(url: str, _model: Any) -> None:
        raise PublishError(f"The file at {url} does not match the local model.")

    monkeypatch.setattr(publish_model, "verify_download", mismatch)
    client = FakeClient()
    with pytest.raises(PublishError, match="does not match"):
        publish_model.publish(args_for(tmp_path, THREE_LABELS), ENV, client)
    assert len(client.uploads) == 1 and client.rows == []


@pytest.mark.parametrize(
    "env, expect_host, message",
    [
        ({"SUPABASE_URL": "https://prod.supabase.co", "SUPABASE_KEY": "k"}, "127.0.0.1", "not '127.0.0.1'"),
        ({"SUPABASE_URL": "http://127.0.0.1:54321"}, "127.0.0.1", "Set SUPABASE_URL and SUPABASE_KEY"),
    ],
    ids=["another host", "no key"],
)
def test_the_target_must_be_the_expected_one(
    tmp_path: Path, env: dict[str, str], expect_host: str, message: str
) -> None:
    args = args_for(tmp_path, THREE_LABELS)
    args.expect_host = expect_host
    client = FakeClient()
    with pytest.raises(PublishError, match=message):
        publish_model.publish(args, env, client)
    assert client.uploads == []


@pytest.mark.parametrize("version", ["", "has space", "a/b", "x" * 65])
def test_a_bad_version_is_refused(tmp_path: Path, version: str) -> None:
    with pytest.raises(PublishError, match="--version"):
        publish_model.publish(args_for(tmp_path, THREE_LABELS, version=version), ENV, FakeClient())


def test_verify_download_compares_hash_and_size(tmp_path: Path) -> None:
    model_path = tmp_path / "m.tflite"
    model_path.write_bytes(b"abc")
    model = publish_model.digest(model_path)

    class Response:
        def __init__(self, body: bytes, status: int = 200) -> None:
            self.body, self.ok, self.status_code = body, status < 400, status

        def __enter__(self) -> "Response":
            return self

        def __exit__(self, *_: object) -> None:
            return None

        def iter_content(self, _size: int) -> list[bytes]:
            return [self.body]

    publish_model.verify_download("u", model, get=lambda *a, **k: Response(b"abc"))
    with pytest.raises(PublishError, match="does not match"):
        publish_model.verify_download("u", model, get=lambda *a, **k: Response(b"abd"))
    with pytest.raises(PublishError, match="answered 404"):
        publish_model.verify_download("u", model, get=lambda *a, **k: Response(b"", 404))


def test_an_empty_model_file_is_refused(tmp_path: Path) -> None:
    empty = tmp_path / "empty.tflite"
    empty.write_bytes(b"")
    with pytest.raises(PublishError, match="empty"):
        publish_model.digest(empty)
