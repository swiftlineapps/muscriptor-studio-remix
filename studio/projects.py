"""Saved projects: one folder per project, `project.json` beside the audio."""

from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO

import soundfile as sf

DATA_DIR = Path(__file__).resolve().parent / "data"

_ID = re.compile(r"[0-9a-f]{32}")
_SUFFIX = re.compile(r"\.[a-z0-9]{1,8}")
_SOUNDFONT_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
# Set by the server. A PUT can't change them.
_SERVER_FIELDS = ("id", "created", "audio_name", "audio_file", "opened", "duration")
_PACKAGE_FORMAT = "muscriptor-project"
_PACKAGE_VERSION = 1
_PACKAGE_MAX_FILES = 10_000
_PACKAGE_MAX_SIZE = 2 * 1024 * 1024 * 1024


class ProjectNotFoundError(KeyError):
    pass


class ProjectAudioMissingError(ProjectNotFoundError):
    """The project exists but has no original recording."""


class ProjectSoundFontMissingError(ProjectNotFoundError):
    """The project has no packaged copy of a referenced SoundFont."""


class ProjectInUseError(RuntimeError):
    """The project's files can't be moved, so it was left as it was."""


def _audio_length(path: Path) -> float | None:
    """Seconds of audio in `path`, or None for a file that can't be read.

    Slow for an MP3, up to seconds, so the result is kept in `project.json`.
    """
    try:
        return round(float(sf.info(str(path)).duration), 3)
    except Exception:  # noqa: BLE001 - any file at all can be uploaded
        return None


class ProjectStore:
    def __init__(self, root: Path = DATA_DIR) -> None:
        self.root = Path(root) / "projects"
        self._lock = threading.Lock()

    def _dir(self, project_id: str) -> Path:
        # Ids come from URLs: only ever build paths from the server's own form.
        if not _ID.fullmatch(project_id):
            raise ProjectNotFoundError(project_id)
        path = self.root / project_id
        if not (path / "project.json").is_file():
            raise ProjectNotFoundError(project_id)
        return path

    def create(
        self,
        filename: str,
        audio: BinaryIO,
        name: str | None = None,
        **fields: Any,
    ) -> dict[str, Any]:
        project_id = uuid.uuid4().hex
        suffix = Path(filename).suffix.lower()
        suffix = suffix if _SUFFIX.fullmatch(suffix) else ".bin"
        path = self.root / project_id
        path.mkdir(parents=True)
        audio_file = f"audio{suffix}"
        with open(path / audio_file, "wb") as out:
            while chunk := audio.read(1024 * 1024):
                out.write(chunk)
        now = time.time()
        doc = {
            "name": name.strip()[:160] if name and name.strip() else Path(filename).stem,
            "status": "created",
            "notes": [],
            "beat_grid": None,
            "opened": now,
            **fields,
            "id": project_id,
            "created": now,
            "updated": now,
            "audio_name": filename,
            "audio_file": audio_file,
            "duration": _audio_length(path / audio_file),
        }
        self._write(path, doc)
        return doc

    def create_score_only(self, name: str = "Untitled score", **fields: Any) -> dict[str, Any]:
        project_id = uuid.uuid4().hex
        path = self.root / project_id
        path.mkdir(parents=True)
        now = time.time()
        doc = {
            "name": Path(name).stem.strip() or "Untitled score",
            "status": "completed",
            "model": None,
            "notes": [],
            "tracks": [],
            "beat_grid": None,
            "meter": None,
            "key": None,
            "audio_name": "",
            "audio_file": None,
            "duration": None,
            **fields,
            "id": project_id,
            "created": now,
            "updated": now,
            "opened": now,
        }
        self._write(path, doc)
        return doc

    def copy(self, project_id: str) -> dict[str, Any]:
        with self._lock:
            source = self._dir(project_id)
            new_id = uuid.uuid4().hex
            destination = self.root / new_id
            try:
                shutil.copytree(source, destination)
            except BaseException:
                shutil.rmtree(destination, ignore_errors=True)
                raise
            now = time.time()
            doc = self._read(destination)
            doc.update(
                id=new_id,
                name=f"Copy of {doc.get('name') or 'Untitled project'}",
                created=now,
                updated=now,
                opened=now,
            )
            try:
                self._rewrite_history_ids(destination, new_id)
                history = destination / "history"
                history.mkdir(exist_ok=True)
                (history / f"revision-{time.time_ns()}-{uuid.uuid4().hex}.json").write_text(
                    json.dumps({**self._read(destination), "id": new_id}, ensure_ascii=False),
                    encoding="utf-8",
                )
                self._write_unlocked(destination, doc)
            except BaseException:
                shutil.rmtree(destination, ignore_errors=True)
                raise
        return doc

    def export_archive(
        self,
        project_id: str,
        soundfonts: dict[str, tuple[str, bytes]] | None = None,
    ) -> bytes:
        with self._lock:
            path = self._dir(project_id)
            references = self._read(path).get("soundfonts", [])
            if not isinstance(references, list):
                references = []
            referenced_ids = {
                item["id"] for item in references
                if isinstance(item, dict) and isinstance(item.get("id"), str)
            }
            font_dir = path / "assets" / "soundfonts"
            packaged_ids = (
                {
                    item.stem
                    for item in font_dir.glob("*")
                    if item.suffix.lower() in {".sf2", ".sf3"}
                }
                if font_dir.is_dir()
                else set()
            )
            output = tempfile.SpooledTemporaryFile(max_size=32 * 1024 * 1024)
            with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr(
                    "manifest.json",
                    json.dumps({"format": _PACKAGE_FORMAT, "version": _PACKAGE_VERSION}),
                )
                for item in path.rglob("*"):
                    if not item.is_file() or item.name.endswith(".tmp"):
                        continue
                    relative = item.relative_to(path).as_posix()
                    if relative == "manifest.json":
                        continue
                    if (
                        soundfonts is not None
                        and relative.startswith("assets/soundfonts/")
                        and Path(relative).stem in soundfonts
                    ):
                        continue
                    archive.write(item, relative)
                for soundfont_id, (suffix, data) in (soundfonts or {}).items():
                    if soundfont_id not in referenced_ids or suffix not in {".sf2", ".sf3"}:
                        raise ValueError("The export contains an invalid SoundFont asset.")
                    archive.writestr(
                        f"assets/soundfonts/{soundfont_id}{suffix}",
                        data,
                    )
                missing = referenced_ids - (soundfonts or {}).keys() - packaged_ids
                if missing:
                    raise ValueError("A referenced SoundFont is missing from this browser.")
            output.seek(0)
            return output.read()

    def import_archive(self, source: BinaryIO) -> dict[str, Any]:
        staging: Path | None = None
        try:
            with zipfile.ZipFile(source) as archive:
                entries = [item for item in archive.infolist() if not item.is_dir()]
                if len(entries) > _PACKAGE_MAX_FILES:
                    raise ValueError("The project archive contains too many files.")
                if sum(item.file_size for item in entries) > _PACKAGE_MAX_SIZE:
                    raise ValueError("The project archive is too large to import.")
                names: set[str] = set()
                for item in entries:
                    relative = PurePosixPath(item.filename)
                    mode = item.external_attr >> 16
                    if (
                        relative.is_absolute()
                        or not relative.parts
                        or item.filename != relative.as_posix()
                        or any(part in {"", ".", ".."} for part in relative.parts)
                        or any(":" in part for part in relative.parts)
                        or "\\" in item.filename
                        or (mode & 0o170000) == 0o120000
                        or item.filename in names
                    ):
                        raise ValueError("The project archive contains an unsafe path.")
                    names.add(item.filename)
                if "manifest.json" not in names or "project.json" not in names:
                    raise ValueError("This archive is missing its project manifest or data.")
                manifest = json.loads(archive.read("manifest.json"))
                if manifest != {"format": _PACKAGE_FORMAT, "version": _PACKAGE_VERSION}:
                    raise ValueError("This is not a supported MuScriptor project archive.")
                doc = json.loads(archive.read("project.json"))
                if not isinstance(doc, dict) or not isinstance(doc.get("name"), str):
                    raise ValueError("The project archive has invalid project data.")

                self.root.mkdir(parents=True, exist_ok=True)
                staging = Path(tempfile.mkdtemp(prefix="import-", dir=self.root))
                for item in entries:
                    if item.filename == "manifest.json":
                        continue
                    destination = staging.joinpath(*PurePosixPath(item.filename).parts)
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(item) as incoming, destination.open("wb") as out:
                        shutil.copyfileobj(incoming, out, length=1024 * 1024)

            audio_file = doc.get("audio_file")
            if audio_file is not None and (
                not isinstance(audio_file, str)
                or PurePosixPath(audio_file).name != audio_file
                or "\\" in audio_file
                or ":" in audio_file
                or not (staging / audio_file).is_file()
            ):
                raise ValueError("The project archive's source audio is missing or invalid.")
            soundfonts = doc.get("soundfonts", [])
            if not isinstance(soundfonts, list):
                raise ValueError("The project archive has invalid SoundFont references.")
            for font in soundfonts:
                if (
                    not isinstance(font, dict)
                    or not isinstance(font.get("id"), str)
                    or not _SOUNDFONT_ID.fullmatch(font["id"])
                    or sum(
                        (staging / "assets" / "soundfonts" / f"{font['id']}{suffix}").is_file()
                        for suffix in (".sf2", ".sf3")
                    ) != 1
                ):
                    raise ValueError("The project archive is missing a referenced SoundFont.")

            new_id = uuid.uuid4().hex
            now = time.time()
            doc.update(id=new_id, created=now, updated=now, opened=now)
            self._rewrite_history_ids(staging, new_id)
            self._write_unlocked(staging, doc)
            destination = self.root / new_id
            with self._lock:
                os.replace(staging, destination)
            staging = None
            return doc
        except (zipfile.BadZipFile, json.JSONDecodeError, UnicodeDecodeError, KeyError) as error:
            raise ValueError("The project archive is invalid or damaged.") from error
        finally:
            if staging is not None:
                shutil.rmtree(staging, ignore_errors=True)

    @staticmethod
    def _rewrite_history_ids(path: Path, project_id: str) -> None:
        history = path / "history"
        if not history.is_dir():
            return
        for revision in history.glob("*.json"):
            doc = json.loads(revision.read_text(encoding="utf-8"))
            if isinstance(doc, dict):
                doc["id"] = project_id
                revision.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")

    def get(self, project_id: str) -> dict[str, Any]:
        with self._lock:
            return self._read(self._dir(project_id))

    @staticmethod
    def _read(path: Path) -> dict[str, Any]:
        # Under the lock: on Windows a reader makes a save's replace fail.
        return json.loads((path / "project.json").read_text(encoding="utf-8"))

    def list(self) -> list[dict[str, Any]]:
        """Every project, newest change first, without its notes."""
        rows = []
        if self.root.is_dir():
            for path in self.root.glob("*/project.json"):
                try:
                    with self._lock:
                        doc = self._read(path.parent)
                except (OSError, json.JSONDecodeError):
                    continue
                if "duration" not in doc:
                    doc["duration"] = self._store_length(path.parent, doc)
                notes = doc.pop("notes", [])
                doc.pop("beat_grid", None)
                rows.append({**doc, "note_count": len(notes), "audio_size": self._size(path.parent, doc)})
        return sorted(rows, key=lambda d: -d.get("updated", 0))

    def _store_length(self, path: Path, doc: dict[str, Any]) -> float | None:
        """Read an older project's audio length, once, and keep it."""
        audio_file = doc.get("audio_file")
        length = _audio_length(path / audio_file) if audio_file else None
        # Outside the lock: an MP3 can take seconds to measure.
        try:
            with self._lock:
                current = self._read(path)
                current["duration"] = length
                self._write_unlocked(path, current)
        except OSError:
            # Deleted meanwhile, or busy. One project must not stop the list:
            # the next list measures it again.
            pass
        return length

    @staticmethod
    def _size(path: Path, doc: dict[str, Any]) -> int:
        audio_file = doc.get("audio_file")
        if not audio_file:
            return 0
        try:
            return (path / audio_file).stat().st_size
        except OSError:
            return 0

    def put(self, project_id: str, doc: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            path = self._dir(project_id)
            current = self._read(path)
            merged = {
                **{k: v for k, v in doc.items() if k not in _SERVER_FIELDS},
                # Not every field is in an older project yet.
                **{k: current[k] for k in _SERVER_FIELDS if k in current},
                "updated": time.time(),
            }
            previous = {k: v for k, v in current.items() if k != "updated"}
            next_state = {k: v for k, v in merged.items() if k != "updated"}
            revision: Path | None = None
            if previous != next_state:
                history = path / "history"
                history.mkdir(exist_ok=True)
                revision = history / f"revision-{time.time_ns()}-{uuid.uuid4().hex}.json"
                revision.write_text(json.dumps(current, ensure_ascii=False), encoding="utf-8")
            try:
                self._write_unlocked(path, merged)
            except BaseException:
                if revision is not None:
                    revision.unlink(missing_ok=True)
                    try:
                        revision.parent.rmdir()
                    except OSError:
                        pass
                raise
        return merged

    def mark_opened(self, project_id: str) -> None:
        """Note that the project was opened. Opening isn't a change to it."""
        with self._lock:
            path = self._dir(project_id)
            current = self._read(path)
            current["opened"] = time.time()
            self._write_unlocked(path, current)

    def delete(self, project_id: str) -> None:
        """Remove the project and its audio.

        The folder is moved out in one step first, so a file in use can only
        stop the whole delete, never leave half a project.
        """
        trash = self.root.parent / "trash"
        target = trash / project_id
        with self._lock:
            path = self._dir(project_id)
            trash.mkdir(parents=True, exist_ok=True)
            shutil.rmtree(target, ignore_errors=True)
            try:
                os.replace(path, target)
            except OSError as e:
                raise ProjectInUseError(
                    "Its files are in use. Close any other Studio tab playing it, then try again."
                ) from e
        shutil.rmtree(target, ignore_errors=True)

    def audio_path(self, project_id: str) -> tuple[Path, str]:
        path = self._dir(project_id)
        doc = self.get(project_id)
        if not doc.get("audio_file"):
            raise ProjectAudioMissingError(project_id)
        audio = path / doc["audio_file"]
        media_type = mimetypes.guess_type(audio.name)[0] or "application/octet-stream"
        return audio, media_type

    def soundfont_path(self, project_id: str, soundfont_id: str) -> Path:
        if not _SOUNDFONT_ID.fullmatch(soundfont_id):
            raise ProjectSoundFontMissingError(soundfont_id)
        path = self._dir(project_id)
        doc = self.get(project_id)
        references = doc.get("soundfonts", [])
        if not isinstance(references, list) or not any(
            isinstance(item, dict) and item.get("id") == soundfont_id for item in references
        ):
            raise ProjectSoundFontMissingError(soundfont_id)
        for suffix in (".sf2", ".sf3"):
            asset = path / "assets" / "soundfonts" / f"{soundfont_id}{suffix}"
            if asset.is_file():
                return asset
        raise ProjectSoundFontMissingError(soundfont_id)

    def _write(self, path: Path, doc: dict[str, Any]) -> None:
        with self._lock:
            self._write_unlocked(path, doc)

    @staticmethod
    def _write_unlocked(path: Path, doc: dict[str, Any]) -> None:
        # Temp file first: a crash mid-write must not damage the saved project.
        fd, tmp = tempfile.mkstemp(dir=path, prefix="project-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                json.dump(doc, out, ensure_ascii=False)
            os.replace(tmp, path / "project.json")
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise
