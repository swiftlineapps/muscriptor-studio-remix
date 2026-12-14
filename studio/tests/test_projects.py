import io
import json
import os
import time
import zipfile

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from studio.app import create_studio_app
from studio.models import SwitchableModel
from studio.projects import ProjectNotFoundError, ProjectStore

GRID = {"bpm": 96.5, "beats_per_bar": 3, "first_downbeat": 0.1, "onset_delay": 0.012}
NOTES = [
    {"id": "n1", "instrument": "violin", "pitch": 74, "start": 0.1 + 0.2, "end": 1 / 3},
    {"id": "n2", "instrument": "drums", "pitch": 36, "start": 1.0000000001, "end": 2.5},
]


class NoExport:
    pass


@pytest.fixture
def store(tmp_path):
    return ProjectStore(tmp_path)


@pytest.fixture
def client(tmp_path):
    holder = SwitchableModel(
        loader=lambda s, d: None, free=lambda: None, exporter=NoExport(), weights={}
    )
    return TestClient(create_studio_app(holder, data_dir=tmp_path))


def create(client, name="song.mp3", body=b"\x00\xffaudio"):
    r = client.post(
        "/studio/api/projects",
        files={"file": (name, body)},
        data={"model": "medium"},
    )
    assert r.status_code == 200
    return r.json()


def test_round_trip_keeps_exact_values(client):
    doc = create(client)
    assert doc["model"] == "medium"
    assert doc["name"] == "song"
    doc["notes"] = NOTES
    doc["beat_grid"] = GRID
    doc["status"] = "completed"
    assert client.put(f"/studio/api/projects/{doc['id']}", json=doc).status_code == 200
    back = client.get(f"/studio/api/projects/{doc['id']}").json()
    assert back["notes"] == NOTES
    assert back["beat_grid"] == GRID
    assert back["status"] == "completed"
    assert back["updated"] >= doc["updated"]


def test_audio_creation_accepts_a_project_name(client):
    response = client.post(
        "/studio/api/projects",
        files={"file": ("source.mp3", b"audio")},
        data={"name": "Arrangement", "model": "medium"},
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Arrangement"


def test_copy_and_project_archive_routes(client):
    original = create(client, name="song.mp3", body=b"audio")
    font_id = "a" * 8 + "-" + "b" * 4 + "-" + "c" * 4 + "-" + "d" * 4 + "-" + "e" * 12
    original["soundfonts"] = [{"id": font_id, "name": "bank.sf2", "bankOffset": 1}]
    assert client.put(f"/studio/api/projects/{original['id']}", json=original).status_code == 200
    copied = client.post(f"/studio/api/projects/{original['id']}/copy")
    assert copied.status_code == 200
    assert copied.json()["name"] == "Copy of song"
    assert client.get(f"/studio/api/projects/{copied.json()['id']}/audio").content == b"audio"

    exported = client.post(
        f"/studio/api/projects/{original['id']}/export",
        files={"soundfonts": (f"{font_id}.sf2", b"font-bytes", "application/octet-stream")},
    )
    assert exported.status_code == 200
    imported = client.post(
        "/studio/api/projects/import",
        files={"file": ("song.muscrmxprj", exported.content, "application/zip")},
    )
    assert imported.status_code == 200
    assert imported.json()["id"] != original["id"]
    assert client.get(f"/studio/api/projects/{imported.json()['id']}/audio").content == b"audio"
    soundfont = client.get(
        f"/studio/api/projects/{imported.json()['id']}/soundfonts/{font_id}"
    )
    assert soundfont.status_code == 200
    assert soundfont.content == b"font-bytes"


def test_mustrack_import_creates_a_named_project(client):
    native = {
        "format": "muscriptor-track",
        "version": 1,
        "source": {"tempo_bpm": 120, "beat_grid": None, "meter": 4, "key": None},
        "tracks": [{"id": "track-1", "name": "Lead", "instrument": "violin", "volume": 90}],
        "notes": [{
            "id": "note-1",
            "trackId": "track-1",
            "instrument": "violin",
            "pitch": 64,
            "start": 0.0,
            "end": 0.5,
        }],
        "customInstruments": [],
        "soundfonts": [],
    }
    response = client.post(
        "/studio/api/projects/from-mustrack",
        json={"name": "Imported arrangement", "track_file": native},
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Imported arrangement"
    assert response.json()["tracks"] == native["tracks"]
    assert response.json()["notes"] == native["notes"]


def test_score_only_projects_persist_without_source_audio(client):
    response = client.post(
        "/studio/api/projects/score-only",
        json={"name": "Blank arrangement"},
    )
    assert response.status_code == 200
    doc = response.json()
    assert doc["name"] == "Blank arrangement"
    assert doc["status"] == "completed"
    assert doc["audio_file"] is None
    assert doc["notes"] == []
    assert client.get(f"/studio/api/projects/{doc['id']}").json()["audio_file"] is None
    assert client.get("/studio/api/projects").status_code == 200
    assert client.get(f"/studio/api/projects/{doc['id']}/audio").status_code == 404
    doc["notes"] = [{
        "id": "score-note",
        "trackId": "score-track",
        "instrument": "violin",
        "pitch": 60,
        "start": 2.5,
        "end": 3.0,
    }]
    assert client.put(f"/studio/api/projects/{doc['id']}", json=doc).status_code == 200
    assert client.get(f"/studio/api/projects/{doc['id']}").json()["notes"] == doc["notes"]


def test_round_trip_keeps_editor_track_range_and_velocity_metadata(client):
    doc = create(client)
    doc.update(
        status="completed",
        notes=[
            {
                "id": "note-1",
                "instrument": "violin",
                "trackId": "track-1",
                "pitch": 74,
                "start": 0.25,
                "end": 0.75,
                "velocity": 63,
            }
        ],
        tracks=[
            {
                "id": "track-1",
                "name": "Lead",
                "instrument": "violin",
                "volume": 81,
                "rangeLow": 58,
                "rangeHigh": 96,
            }
        ],
        key={"tonic": 2, "mode": "minor"},
    )
    assert client.put(f"/studio/api/projects/{doc['id']}", json=doc).status_code == 200
    back = client.get(f"/studio/api/projects/{doc['id']}").json()

    assert back["notes"] == doc["notes"]
    assert back["tracks"] == doc["tracks"]
    assert back["key"] == doc["key"]


def test_audio_bytes_are_preserved(client):
    doc = create(client, body=bytes(range(256)) * 10)
    r = client.get(f"/studio/api/projects/{doc['id']}/audio")
    assert r.content == bytes(range(256)) * 10
    assert r.headers["content-type"].startswith("audio/")


def test_unicode_filename(client):
    doc = create(client, name="09-Kočky.mp3")
    assert doc["name"] == "09-Kočky"
    assert doc["audio_name"] == "09-Kočky.mp3"
    assert client.get(f"/studio/api/projects/{doc['id']}").json()["name"] == "09-Kočky"


def test_server_fields_cannot_be_overwritten(client):
    doc = create(client)
    pid, created = doc["id"], doc["created"]
    doc.update(id="0" * 32, created=1, audio_file="../../evil.py")
    client.put(f"/studio/api/projects/{pid}", json=doc)
    back = client.get(f"/studio/api/projects/{pid}").json()
    assert back["id"] == pid
    assert back["created"] == created
    assert back["audio_file"] == "audio.mp3"


@pytest.mark.parametrize("bad", ["abc", "..%2F..", "%2e%2e", "0" * 32, "A" * 32])
def test_bad_ids_are_404(client, bad):
    assert client.get(f"/studio/api/projects/{bad}").status_code == 404
    assert client.put(f"/studio/api/projects/{bad}", json={}).status_code == 404
    assert client.get(f"/studio/api/projects/{bad}/audio").status_code == 404


def test_odd_suffix_does_not_reach_the_path(store):
    doc = store.create("x.mp3/../../evil", io.BytesIO(b"a"))
    assert doc["audio_file"] == "audio.bin"


def test_failed_write_keeps_the_saved_project(store, monkeypatch):
    doc = store.create("a.wav", io.BytesIO(b"a"))
    doc["notes"] = NOTES
    store.put(doc["id"], doc)

    def boom(*args):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", boom)
    doc["notes"] = []
    with pytest.raises(OSError):
        store.put(doc["id"], doc)
    monkeypatch.undo()
    assert store.get(doc["id"])["notes"] == NOTES
    folder = store.root / doc["id"]
    assert sorted(p.name for p in folder.iterdir()) == ["audio.wav", "history", "project.json"]
    assert len(list((folder / "history").glob("*.json"))) == 1


def test_a_truncated_temp_file_is_ignored(store):
    doc = store.create("a.wav", io.BytesIO(b"a"))
    (store.root / doc["id"] / "project-x.tmp").write_text('{"notes": [')
    assert json.loads((store.root / doc["id"] / "project.json").read_text())["id"] == doc["id"]
    assert store.get(doc["id"])["id"] == doc["id"]


def test_lists_newest_first_without_notes(client):
    first = create(client, name="one.mp3")
    second = create(client, name="two.mp3")
    second["notes"] = NOTES
    client.put(f"/studio/api/projects/{second['id']}", json=second)
    rows = client.get("/studio/api/projects").json()
    assert [r["name"] for r in rows] == ["two", "one"]
    assert rows[0]["note_count"] == 2
    assert "notes" not in rows[0]
    assert first["id"] == rows[1]["id"]


def test_lists_nothing_when_empty(client):
    assert client.get("/studio/api/projects").json() == []


def test_unknown_id_raises(store):
    with pytest.raises(ProjectNotFoundError):
        store.get("f" * 32)


def test_copy_preserves_project_files_and_saved_history(store):
    source = store.create("song.wav", io.BytesIO(b"audio"))
    source_dir = store.root / source["id"]
    (source_dir / "score.musicxml").write_text("<score/>", encoding="utf-8")
    (source_dir / "assets" / "soundfonts").mkdir(parents=True)
    font_id = "a" * 8 + "-" + "b" * 4 + "-" + "c" * 4 + "-" + "d" * 4 + "-" + "e" * 12
    (source_dir / "assets" / "soundfonts" / f"{font_id}.sf2").write_bytes(b"font")
    saved = store.put(source["id"], {**source, "notes": NOTES})

    copied = store.copy(source["id"])
    copied_dir = store.root / copied["id"]

    assert copied["name"] == "Copy of song"
    assert copied["id"] != source["id"]
    assert store.get(copied["id"])["notes"] == NOTES
    assert (copied_dir / "audio.wav").read_bytes() == b"audio"
    assert (copied_dir / "score.musicxml").read_text(encoding="utf-8") == "<score/>"
    revisions = list((copied_dir / "history").glob("*.json"))
    assert len(revisions) == 2
    assert all(json.loads(revision.read_text(encoding="utf-8"))["id"] == copied["id"] for revision in revisions)
    assert saved["id"] == source["id"]


def test_project_archive_round_trip_preserves_files_history_and_soundfonts(store):
    source = store.create("song.wav", io.BytesIO(b"audio"))
    font_id = "a" * 8 + "-" + "b" * 4 + "-" + "c" * 4 + "-" + "d" * 4 + "-" + "e" * 12
    source = store.put(source["id"], {**source, "soundfonts": [{"id": font_id, "name": "bank.sf2", "bankOffset": 1}]})
    (store.root / source["id"] / "score.musicxml").write_text("<score/>", encoding="utf-8")
    archive = store.export_archive(source["id"], {font_id: (".sf2", b"font-bytes")})
    imported = store.import_archive(io.BytesIO(archive))
    imported_dir = store.root / imported["id"]

    assert imported["id"] != source["id"]
    assert imported["soundfonts"] == source["soundfonts"]
    assert (imported_dir / "audio.wav").read_bytes() == b"audio"
    assert (imported_dir / "score.musicxml").read_text(encoding="utf-8") == "<score/>"
    assert store.soundfont_path(imported["id"], font_id).read_bytes() == b"font-bytes"
    revision = next((imported_dir / "history").glob("*.json"))
    assert json.loads(revision.read_text(encoding="utf-8"))["id"] == imported["id"]


def test_project_archive_rejects_traversal(store):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("manifest.json", json.dumps({"format": "muscriptor-project", "version": 1}))
        archive.writestr("project.json", json.dumps({"audio_file": None}))
        archive.writestr("../outside.txt", "unsafe")
    buffer.seek(0)
    with pytest.raises(ValueError, match="unsafe path"):
        store.import_archive(buffer)


def wav(seconds=2.0, rate=8000):
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(int(seconds * rate)), rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def row(client, project_id):
    return next(r for r in client.get("/studio/api/projects").json() if r["id"] == project_id)


class TestLength:
    def test_a_listed_project_has_its_length_and_size(self, client):
        body = wav(2.0)
        doc = create(client, "a.wav", body)
        listed = row(client, doc["id"])
        assert listed["duration"] == pytest.approx(2.0)
        assert listed["audio_size"] == len(body)

    def test_unreadable_audio_lists_without_a_length(self, client):
        doc = create(client, "a.mp3", b"not audio")
        listed = row(client, doc["id"])
        assert listed["duration"] is None
        assert listed["audio_size"] == 9

    def test_an_older_project_is_measured_once(self, client, tmp_path, monkeypatch):
        doc = create(client, "a.wav", wav())
        file = tmp_path / "projects" / doc["id"] / "project.json"
        saved = json.loads(file.read_text(encoding="utf-8"))
        del saved["duration"]
        file.write_text(json.dumps(saved), encoding="utf-8")

        calls = []
        real = sf.info
        monkeypatch.setattr("studio.projects.sf.info", lambda p: calls.append(p) or real(p))
        assert row(client, doc["id"])["duration"] == pytest.approx(2.0)
        row(client, doc["id"])
        fetched = client.get(f"/studio/api/projects/{doc['id']}").json()
        client.put(f"/studio/api/projects/{doc['id']}", json=fetched)
        row(client, doc["id"])
        assert len(calls) == 1

    def test_a_put_from_an_older_page_keeps_the_length_and_last_opened(self, client):
        doc = create(client, "a.wav", wav())
        client.post(f"/studio/api/projects/{doc['id']}/opened")
        opened = client.get(f"/studio/api/projects/{doc['id']}").json()["opened"]
        stale = {**doc, "opened": 1.0}
        del stale["duration"]
        saved = client.put(f"/studio/api/projects/{doc['id']}", json=stale).json()
        assert saved["opened"] == opened
        assert saved["duration"] == pytest.approx(2.0)

    def test_a_put_works_before_an_older_project_is_measured(self, client, tmp_path):
        doc = create(client, "a.wav", wav())
        file = tmp_path / "projects" / doc["id"] / "project.json"
        saved = json.loads(file.read_text(encoding="utf-8"))
        del saved["duration"]
        file.write_text(json.dumps(saved), encoding="utf-8")
        assert client.put(f"/studio/api/projects/{doc['id']}", json=saved).status_code == 200


    def test_a_put_cannot_change_the_length(self, client):
        doc = create(client, "a.wav", wav())
        saved = client.put(f"/studio/api/projects/{doc['id']}", json={**doc, "duration": 999.0}).json()
        assert saved["duration"] == pytest.approx(2.0)

    def test_a_length_that_cannot_be_kept_does_not_stop_the_list(self, client, tmp_path, monkeypatch):
        doc = create(client, "a.wav", wav())
        file = tmp_path / "projects" / doc["id"] / "project.json"
        saved = json.loads(file.read_text(encoding="utf-8"))
        del saved["duration"]
        file.write_text(json.dumps(saved), encoding="utf-8")

        def refuse(a, b):
            raise PermissionError("busy")

        monkeypatch.setattr("studio.projects.os.replace", refuse)
        assert row(client, doc["id"])["duration"] == pytest.approx(2.0)
        monkeypatch.undo()
        assert "duration" not in json.loads(file.read_text(encoding="utf-8"))
        row(client, doc["id"])
        assert "duration" in json.loads(file.read_text(encoding="utf-8"))


class TestOpened:
    def test_opening_changes_last_opened_and_not_updated(self, client):
        doc = create(client)
        before = client.get(f"/studio/api/projects/{doc['id']}").json()
        time.sleep(0.01)
        assert client.post(f"/studio/api/projects/{doc['id']}/opened").status_code == 204
        after = client.get(f"/studio/api/projects/{doc['id']}").json()
        assert after["opened"] > before["opened"]
        assert after["updated"] == before["updated"]

    def test_an_unknown_project_is_404(self, client):
        assert client.post(f"/studio/api/projects/{'a' * 32}/opened").status_code == 404


class TestDelete:
    def test_removes_the_project_and_its_audio(self, client, tmp_path):
        doc = create(client)
        assert client.delete(f"/studio/api/projects/{doc['id']}").status_code == 204
        assert client.get(f"/studio/api/projects/{doc['id']}").status_code == 404
        assert client.get("/studio/api/projects").json() == []
        assert not (tmp_path / "projects" / doc["id"]).exists()
        assert not (tmp_path / "trash" / doc["id"]).exists()

    @pytest.mark.parametrize("bad", ["a" * 32, "notanid", "A" * 32])
    def test_a_bad_id_is_404(self, client, bad):
        assert client.delete(f"/studio/api/projects/{bad}").status_code == 404

    def test_a_path_is_not_an_id(self, client, tmp_path):
        doc = create(client)
        assert client.delete("/studio/api/projects/../projects").status_code != 204
        assert (tmp_path / "projects" / doc["id"]).is_dir()

    def test_files_in_use_lose_nothing(self, client, tmp_path, monkeypatch):
        doc = create(client)

        def refuse(a, b):
            raise PermissionError("in use")

        monkeypatch.setattr("studio.projects.os.replace", refuse)
        r = client.delete(f"/studio/api/projects/{doc['id']}")
        assert r.status_code == 409
        assert "in use" in r.json()["detail"]
        monkeypatch.undo()
        assert client.get(f"/studio/api/projects/{doc['id']}").status_code == 200
        assert (tmp_path / "projects" / doc["id"] / doc["audio_file"]).is_file()

    def test_a_leftover_in_the_trash_is_never_listed(self, client, tmp_path):
        doc = create(client)
        leftover = tmp_path / "trash" / doc["id"]
        leftover.mkdir(parents=True)
        (leftover / "project.json").write_text("{}", encoding="utf-8")
        assert [r["id"] for r in client.get("/studio/api/projects").json()] == [doc["id"]]
        assert client.delete(f"/studio/api/projects/{doc['id']}").status_code == 204
        assert client.get("/studio/api/projects").json() == []

