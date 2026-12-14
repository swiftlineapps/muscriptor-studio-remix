"""The Studio server: upstream's app plus `/studio`, with upstream untouched."""

from __future__ import annotations

import asyncio
import io
import json
import math
import re
import tempfile
import uuid
import wave
import zipfile
import xml.etree.ElementTree as ET
from collections.abc import Callable
from pathlib import Path
from typing import Annotated, Any, Literal

import mido
import numpy as np
import soundfile as sf
from fastapi import APIRouter, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, model_validator

import muscriptor.server as upstream_server
from muscriptor.server import ExportNote as UpstreamExportNote
from muscriptor.server import ExportRequest, create_app
from muscriptor.tokenizer.mt3 import MT3_FULL_PLUS_GROUP_NAMES
from muscriptor.utils.beats import BeatGrid
from muscriptor.utils.midi import ExportOptions, Timeline, nearest, resolve_grid, timeline_for
from muscriptor.utils.sheets import MuseScoreError, MuseScoreNotFoundError
from muscriptor.utils.audio import _read_non_wav_file, _read_wav_file
from studio.analysis import Key, analyze
from studio.engrave import score_measures, write_musicxml, write_score
from studio.musicxml_import import (
    MusicXmlImportError,
    embed_muscriptor_metadata,
    parse_musicxml,
)
from studio.sync import build_sync
from studio.fretboard import is_playable_group, separate_string_notes
from studio.tab import Fretboard
from studio.instruments import scan_instruments
from studio.models import (
    ModelBusyError,
    ModelLoadError,
    ModelMissingError,
    SwitchableModel,
)
from studio.tagger import safe_tag
from studio.tracks import base_instrument, write_midi
from studio.projects import (
    DATA_DIR,
    ProjectAudioMissingError,
    ProjectInUseError,
    ProjectNotFoundError,
    ProjectSoundFontMissingError,
    ProjectStore,
)

HERE = Path(__file__).resolve().parent
ORIGINAL_WEB = HERE.parent / "muscriptor" / "web_dist"
STUDIO_WEB = HERE / "web_dist"
PLACEHOLDER = HERE / "placeholder"

TRANSCRIBE_PATHS = ("/transcribe", "/transcribe/midi")
SCORE_SUBDIVISION = 4
SCAN_PATH = re.compile(r"/studio/api/projects/[^/]+/detect-instruments")


class TranscribeGuard:
    """Counts transcribe requests so a model switch can't run under one.

    Pure ASGI on purpose: `BaseHTTPMiddleware` buffers streaming responses and
    would hold back the `/transcribe` event feed.
    """

    def __init__(self, app, holder: SwitchableModel, autoload: str | None = None) -> None:
        self.app = app
        self.holder = holder
        self.autoload = autoload

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST":
            await self.app(scope, receive, send)
            return
        if scope["path"] in TRANSCRIBE_PATHS:
            enter, leave = self.holder.try_enter_request, self.holder.leave_request
        elif SCAN_PATH.fullmatch(scope["path"]):
            enter, leave = self.holder.try_enter_scan, self.holder.leave_scan
        else:
            await self.app(scope, receive, send)
            return
        refused = enter()
        if refused == "no model loaded" and self.autoload and scope["path"] in TRANSCRIBE_PATHS:
            try:
                await asyncio.to_thread(self.holder.load, self.autoload)
                refused = enter()
            except (ModelBusyError, ModelLoadError, ModelMissingError) as e:
                refused = str(e)
        if refused is not None:
            body = json.dumps({"detail": refused}).encode()
            await send(
                {
                    "type": "http.response.start",
                    "status": 503,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"content-length", str(len(body)).encode()),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})
            return
        try:
            await self.app(scope, receive, send)
        finally:
            leave()


class StudioFiles(StaticFiles):
    """Static files, with the page always checked for a newer build.

    Build outputs have hashed names, so they can be cached for good. The page
    naming them can't: without this header a browser may reuse an old page, and
    with it the old interface, after an update.
    """

    def file_response(self, full_path, *args, **kwargs):
        response = super().file_response(full_path, *args, **kwargs)
        if str(full_path).endswith(".html"):
            response.headers["Cache-Control"] = "no-cache"
        return response


class ModelChoice(BaseModel):
    size: str


class ScoreOnlyProjectRequest(BaseModel):
    name: str = Field(default="Untitled score", max_length=160)


class NativeTrackProjectRequest(BaseModel):
    name: str = Field(default="Imported tracks", max_length=160)
    track_file: dict[str, Any]


class Onsets(BaseModel):
    onsets: list[float]


class AnalysisNote(BaseModel):
    instrument: str
    pitch: int
    start: float
    end: float


class ChosenKey(BaseModel):
    tonic: int = Field(ge=0, le=11)
    mode: Literal["major", "minor"]

    def as_key(self) -> Key:
        return Key(tonic=self.tonic, mode=self.mode, confidence=1.0)


class AnalysisRequest(BaseModel):
    """Notes in streamed time, as a project stores them."""

    notes: list[AnalysisNote]
    beat_grid: dict[str, Any] | None = None
    key: ChosenKey | None = None


class StringValidationTrack(BaseModel):
    id: str
    tuning: Literal["guitar", "drop_d", "bass", "ukulele", "ukulele_low_g"]
    capo: int = Field(default=0, ge=0, le=7)
    fret_count: int = Field(default=15, ge=4, le=36)


class StringValidationNote(BaseModel):
    id: str
    track_id: str
    pitch: int = Field(ge=0, le=127)
    start: float = Field(allow_inf_nan=False)
    end: float = Field(allow_inf_nan=False)

    @model_validator(mode="after")
    def positive_duration(self):
        if self.end <= self.start:
            raise ValueError("note end must be after its start")
        return self


class StringValidationRequest(BaseModel):
    tracks: list[StringValidationTrack] = Field(max_length=512)
    notes: list[StringValidationNote] = Field(max_length=50000)


class StringSeparationRequest(BaseModel):
    tuning: Literal["guitar", "drop_d", "bass", "ukulele", "ukulele_low_g"]
    capo: int = Field(default=0, ge=0, le=7)
    fret_count: int = Field(default=15, ge=4, le=36)
    max_polyphony: int | None = Field(default=None, ge=1, le=64)
    max_tracks: int = Field(default=32, ge=1, le=32)
    notes: list[StringValidationNote] = Field(max_length=50000)


def _unplayable_overlaps(body: StringValidationRequest) -> dict[str, Any]:
    tracks = {track.id: track for track in body.tracks}
    by_track: dict[str, list[StringValidationNote]] = {}
    for note in body.notes:
        if note.track_id in tracks and note.end > note.start:
            by_track.setdefault(note.track_id, []).append(note)

    groups: list[list[str]] = []
    seen: set[tuple[str, ...]] = set()
    for track_id, notes in by_track.items():
        track = tracks[track_id]
        events: dict[float, dict[str, list[StringValidationNote]]] = {}
        for note in notes:
            events.setdefault(note.start, {"start": [], "end": []})["start"].append(note)
            events.setdefault(note.end, {"start": [], "end": []})["end"].append(note)
        active: dict[str, StringValidationNote] = {}
        for time in sorted(events):
            at = events[time]
            for note in at["end"]:
                active.pop(note.id, None)
            for note in at["start"]:
                active[note.id] = note
            current = list(active.values())
            if current and not is_playable_group(
                [note.pitch for note in current],
                track.tuning,
                track.capo,
                track.fret_count,
            ):
                group = tuple(sorted(active))
                if group not in seen:
                    seen.add(group)
                    groups.append(list(group))

    unplayable = {note_id for group in groups for note_id in group}
    return {
        "unplayable_note_ids": sorted(unplayable),
        "groups": groups,
    }


class StudioExportNote(UpstreamExportNote):
    """Studio-only note settings; upstream transcription/export stays unchanged."""

    volume: int = Field(default=127, ge=0, le=127)
    velocity: int = Field(default=100, ge=1, le=127)
    track_name: str | None = Field(default=None, min_length=1, max_length=80)
    track_id: str | None = Field(default=None, max_length=128)
    midi_program: int | None = Field(default=None, ge=0, le=127)


class TrackExportRequest(ExportRequest):
    notes: list[StudioExportNote]


class SyncNames(BaseModel):
    """What the sync data says about its files, as far as the caller knows."""

    score_filename: str | None = None
    audio_filename: str | None = None
    audio_duration: float | None = None


class ScoreRequest(ExportRequest):
    """`/export`'s request, plus what the score needs."""

    notes: list[StudioExportNote]
    key: ChosenKey | None = None
    chords: bool = True
    page: Literal["a4", "letter"] = "letter"
    fretboard: Fretboard | None = None
    track_names: dict[str, str] = Field(default_factory=dict)
    sync: SyncNames | None = None
    muscriptor_metadata: dict[str, Any] | None = None

    @model_validator(mode="after")
    def bounded_muscriptor_metadata(self):
        if self.muscriptor_metadata is not None:
            try:
                size = len(json.dumps(self.muscriptor_metadata, allow_nan=False).encode("utf-8"))
            except (TypeError, ValueError) as error:
                raise ValueError("MuScriptor MusicXML metadata must be valid JSON.") from error
            if size > 16 * 1024 * 1024:
                raise ValueError("MuScriptor MusicXML metadata exceeds the 16 MB limit.")
        return self


def _score_fretboard(body: ScoreRequest) -> Fretboard | None:
    if body.fretboard is None or body.fretboard.tab is None:
        return body.fretboard
    track_name = body.track_names.get(body.fretboard.tab)
    return body.fretboard.model_copy(update={"tab_name": track_name})


def _name_musicxml_tracks(path: Path, notes: list[StudioExportNote]) -> None:
    """Keep the editor's track labels instead of MuseScore's GM instrument names."""
    names = {
        note.instrument.replace("_", " ").replace("#", " ").strip().lower(): note.track_name
        for note in notes
        if note.track_name
    }
    if not names:
        return
    tree = ET.parse(path)
    root = tree.getroot()
    parts = {part.get("id"): part for part in root.findall("part")}
    changed = False
    for score_part in root.iter("score-part"):
        part = parts.get(score_part.get("id"))
        part_name = (score_part.findtext("part-name") or "").strip().lower()
        segments = {part_name, *(segment.strip() for segment in part_name.split(", "))}
        match = next(
            (name for alias, name in names.items() if alias in segments or alias in part_name),
            None,
        )
        if match is None:
            # MuseScore may use the selected display label in the first segment.
            match = next((name for name in names.values() if name and name.lower() in part_name), None)
        if match is None:
            continue
        part_title = score_part.find("part-name")
        if part_title is not None:
            part_title.text = match
        abbreviation = score_part.find("part-abbreviation")
        if abbreviation is not None:
            abbreviation.text = match[:12]
        for instrument_name in score_part.findall("score-instrument/instrument-name"):
            instrument_name.text = match
        if part is not None:
            for instrument_name in part.findall(".//instrument-name"):
                instrument_name.text = match
        changed = True
    if changed:
        tree.write(path, encoding="utf-8", xml_declaration=True)


def _embed_musicxml_metadata(path: Path, body: ScoreRequest) -> None:
    if body.muscriptor_metadata is None:
        return
    xml = path.read_bytes()
    track_ids_by_name: dict[str, list[str]] = {}
    for note in body.notes:
        if note.track_id and note.track_name:
            ids = track_ids_by_name.setdefault(note.track_name, [])
            if note.track_id not in ids:
                ids.append(note.track_id)
    used: dict[str, int] = {}
    part_track_ids: list[str | None] = []
    try:
        root = ET.fromstring(xml)
        parts = {part.get("id"): part for part in root.findall("part")}
        for score_part in root.findall("part-list/score-part"):
            part = parts.get(score_part.get("id"))
            if part is None or not part.findall(".//note"):
                continue
            name = (score_part.findtext("part-name") or "").strip()
            candidates = track_ids_by_name.get(name, [])
            index = used.get(name, 0)
            part_track_ids.append(candidates[index] if index < len(candidates) else None)
            used[name] = index + 1
    except ET.ParseError:
        return
    path.write_bytes(embed_muscriptor_metadata(xml, body.muscriptor_metadata, part_track_ids))


def _usable_native_track_payload(value: Any) -> bool:
    if not isinstance(value, dict) or value.get("format") != "muscriptor-track" or value.get("version") != 1:
        return False
    tracks = value.get("tracks")
    notes = value.get("notes")
    custom = value.get("customInstruments")
    soundfonts = value.get("soundfonts")
    source = value.get("source")
    if (
        not isinstance(tracks, list) or not isinstance(notes, list)
        or not isinstance(custom, list) or not isinstance(soundfonts, list)
        or not isinstance(source, dict) or len(tracks) > 512 or len(notes) > 1_000_000
    ):
        return False
    track_ids = {
        track.get("id")
        for track in tracks
        if isinstance(track, dict) and isinstance(track.get("id"), str)
    }
    if len(track_ids) != len(tracks):
        return False
    if any(
        not isinstance(track, dict)
        or not track.get("id")
        or not isinstance(track.get("name"), str)
        or not isinstance(track.get("instrument"), str)
        or not isinstance(track.get("volume"), (int, float))
        or not 0 <= track["volume"] <= 127
        or any(
            track.get(field) is not None
            and (
                not isinstance(track.get(field), int)
                or not 0 <= track[field] <= 127
            )
            for field in ("rangeLow", "rangeHigh")
        )
        or (
            track.get("maxPolyphony") is not None
            and (
                not isinstance(track.get("maxPolyphony"), int)
                or not 1 <= track["maxPolyphony"] <= 64
            )
        )
        for track in tracks
    ):
        return False
    custom_ids = {
        item.get("id")
        for item in custom
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }
    soundfont_ids = {
        item.get("id")
        for item in soundfonts
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }
    if len(custom_ids) != len(custom) or len(soundfont_ids) != len(soundfonts):
        return False
    tempo_bpm = source.get("tempo_bpm")
    meter = source.get("meter")
    if tempo_bpm is not None and (
        not isinstance(tempo_bpm, (int, float))
        or not math.isfinite(tempo_bpm)
        or tempo_bpm <= 0
    ):
        return False
    if meter is not None and (
        not isinstance(meter, (int, float))
        or not math.isfinite(meter)
        or meter <= 0
    ):
        return False
    key = source.get("key")
    if key is not None and (
        not isinstance(key, dict)
        or not isinstance(key.get("tonic"), int)
        or not 0 <= key["tonic"] <= 11
        or key.get("mode") not in {"major", "minor"}
    ):
        return False
    for instrument in custom:
        if (
            not isinstance(instrument, dict)
            or not isinstance(instrument.get("name"), str)
            or not isinstance(instrument.get("program"), int)
            or not 0 <= instrument["program"] <= 127
            or not isinstance(instrument.get("gmFallbackProgram"), int)
            or not 0 <= instrument["gmFallbackProgram"] <= 127
            or (
                instrument.get("soundfontId") is not None
                and instrument.get("soundfontId") not in soundfont_ids
            )
        ):
            return False
    for soundfont in soundfonts:
        if (
            not isinstance(soundfont, dict)
            or not isinstance(soundfont.get("name"), str)
            or not isinstance(soundfont.get("bankOffset"), int)
        ):
            return False
    if any(
        track.get("customInstrumentId") is not None
        and track.get("customInstrumentId") not in custom_ids
        for track in tracks
    ):
        return False
    grid = source.get("beat_grid")
    if grid is not None:
        if not isinstance(grid, dict):
            return False
        for field in ("bpm", "first_downbeat", "onset_delay"):
            value = grid.get(field)
            if not isinstance(value, (int, float)) or not math.isfinite(value):
                return False
        if grid["bpm"] <= 0:
            return False
        meter_value = grid.get("beats_per_bar")
        if meter_value is not None and (
            not isinstance(meter_value, (int, float))
            or not math.isfinite(meter_value)
            or meter_value <= 0
        ):
            return False
        if grid.get("steady") is not None and not isinstance(grid.get("steady"), bool):
            return False
        beats = grid.get("beats")
        if beats is not None and (
            not isinstance(beats, list)
            or len(beats) > 200_000
            or any(not isinstance(beat, (int, float)) or not math.isfinite(beat) for beat in beats)
            or any(current <= previous for previous, current in zip(beats, beats[1:]))
        ):
            return False
    note_ids: set[str] = set()
    for note in notes:
        if not isinstance(note, dict):
            return False
        note_id = note.get("id")
        start, end, pitch = note.get("start"), note.get("end"), note.get("pitch")
        if (
            not isinstance(note_id, str) or not note_id or note_id in note_ids
            or note.get("trackId") not in track_ids
            or not isinstance(note.get("instrument"), str)
            or not isinstance(pitch, int) or not 0 <= pitch <= 127
            or not isinstance(start, (int, float)) or not math.isfinite(start)
            or not isinstance(end, (int, float)) or not math.isfinite(end) or end <= start
            or ("velocity" in note and (
                not isinstance(note["velocity"], int) or not 0 <= note["velocity"] <= 127
            ))
        ):
            return False
        note_ids.add(note_id)
    return True


def read_compressed(source: io.BytesIO):
    """Decode a non-WAV file held in memory, allowing zero bytes before its audio.

    Some MP3 encoders leave them. libsndfile only reads such a file when its
    name ends in .mp3, and a file in memory has no name.
    """
    try:
        return _read_non_wav_file(source)
    except sf.LibsndfileError:
        source.seek(0)
        return _read_non_wav_file(io.BytesIO(source.read().lstrip(b"\0")))


def read_audio(path: Path):
    """Decode `path` the way `/transcribe` does: WAV first, then anything else."""
    with open(path, "rb") as f:
        data = f.read()
    try:
        return _read_wav_file(io.BytesIO(data))
    except (wave.Error, EOFError):
        return read_compressed(io.BytesIO(data))


def encode_mp3(wav: Any, rate: int) -> bytes:
    """MP3 bytes for samples shaped (channels, n) or (n,)."""
    data = np.asarray(wav, dtype=np.float32)
    buffer = io.BytesIO()
    sf.write(buffer, data.T if data.ndim > 1 else data, rate, format="MP3", subtype="MPEG_LAYER_III",
             bitrate_mode="VARIABLE", compression_level=0.0)
    return buffer.getvalue()


def grid_to_json(grid: Any) -> dict[str, Any]:
    """The fields `/transcribe` sends as `beat_grid`."""
    return {
        "bpm": grid.bpm,
        "beats_per_bar": grid.beats_per_bar,
        "first_downbeat": grid.first_downbeat,
        "onset_delay": grid.onset_delay,
        "beat_subdivision": grid.beat_subdivision,
        "steady": grid.steady,
        "beats": None if grid.beats is None else [round(float(b), 3) for b in np.asarray(grid.beats)],
    }


def create_studio_app(
    holder: SwitchableModel,
    original_web: Path | None = ORIGINAL_WEB,
    studio_web: Path | None = None,
    data_dir: Path = DATA_DIR,
    autoload: str | None = None,
    tagger: Callable[[Any, int], list[dict[str, Any]]] | None = safe_tag,
) -> FastAPI:
    # web_dir=None: upstream mounts "/" last, which would swallow anything
    # added after it. It is mounted below instead, once Studio's routes exist.
    app = create_app(holder, web_dir=None)
    # `/transcribe` is upstream's and looks this name up on each call. Only a
    # process running Studio gets the swap, so the original server is unchanged.
    upstream_server._read_non_wav_file = read_compressed
    app.add_middleware(TranscribeGuard, holder=holder, autoload=autoload)

    api = APIRouter(prefix="/studio/api")
    store = ProjectStore(data_dir)

    @api.get("/models")
    async def list_models():
        return {
            "models": holder.available(),
            "active": holder.active,
            "busy": holder.busy,
            "switching": holder.switching,
        }

    @api.post("/model")
    async def choose_model(choice: ModelChoice):
        try:
            await asyncio.to_thread(holder.load, choice.size)
        except ModelMissingError as e:
            raise HTTPException(status_code=404, detail=str(e)) from e
        except ModelBusyError as e:
            raise HTTPException(status_code=409, detail=str(e)) from e
        except ModelLoadError as e:
            raise HTTPException(status_code=500, detail=str(e)) from e
        return {"active": holder.active}

    @api.post("/analysis")
    async def analysis(body: AnalysisRequest):
        """Key and chords for the notes as they stand. Needs no model."""
        delay = (body.beat_grid or {}).get("onset_delay") or 0.0
        shown = [
            n.model_copy(update={"start": n.start - delay, "end": n.end - delay})
            for n in body.notes
        ]
        chosen = body.key.as_key() if body.key else None
        return await asyncio.to_thread(analyze, shown, body.beat_grid, chosen)

    @api.post("/analysis/string-playability")
    async def string_playability(body: StringValidationRequest):
        """Find overlapping note groups that cannot be played on their assigned strings."""
        return await asyncio.to_thread(_unplayable_overlaps, body)

    @api.post("/analysis/separate-strings")
    async def separate_strings(body: StringSeparationRequest):
        return await asyncio.to_thread(
            separate_string_notes,
            [note.model_dump() for note in body.notes],
            body.tuning,
            body.capo,
            body.fret_count,
            body.max_polyphony,
            body.max_tracks,
        )

    @api.post("/import/musicxml")
    async def import_musicxml(file: Annotated[UploadFile, File()]):
        filename = file.filename or "score.musicxml"
        if Path(filename).suffix.lower() not in {".xml", ".musicxml", ".mxl"}:
            raise HTTPException(status_code=400, detail="Choose a MusicXML or MXL file.")
        data = await file.read(32 * 1024 * 1024 + 1)
        try:
            return await asyncio.to_thread(parse_musicxml, data, filename)
        except MusicXmlImportError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    def request_grid(body: ExportRequest) -> BeatGrid | None:
        if body.beat_grid is None:
            return None
        fields = body.beat_grid.model_dump()
        beats = fields.pop("beats")
        return BeatGrid(**fields, beats=None if beats is None else np.asarray(beats))

    @api.post("/export")
    async def export_midi(body: TrackExportRequest):
        """Upstream's `/export`, which also knows tracks split from one instrument."""
        bases = {base_instrument(n.instrument) for n in body.notes}
        unknown = sorted(
            base
            for base in bases
            if base not in MT3_FULL_PLUS_GROUP_NAMES
            and not (
                base.startswith("program_")
                and base.removeprefix("program_").isdigit()
                and 0 <= int(base.removeprefix("program_")) <= 127
            )
        )
        if unknown:
            raise HTTPException(
                status_code=400, detail=f"unknown instrument name(s): {', '.join(unknown)}"
            )
        midi = await asyncio.to_thread(
            write_midi,
            holder.events_to_midi_bytes,
            body.notes,
            beat_grid=request_grid(body),
            export=ExportOptions(**body.options.model_dump()),
        )
        return Response(content=midi, media_type="audio/midi")

    def score_inputs(body: ScoreRequest) -> tuple[BeatGrid | None, ExportOptions]:
        grid = request_grid(body)
        options = body.options.model_dump()
        # Bar lines and note values need a grid to sit on. Upstream skips
        # quantizing when no subdivision was measured, which would let MuseScore
        # pick its own meter, so sheet music falls back to sixteenths.
        options["quantize"] = grid is not None
        if grid is not None and not options["subdivision"] and not grid.beat_subdivision:
            options["subdivision"] = SCORE_SUBDIVISION
        return grid, ExportOptions(**options)

    def score_midi(body: ScoreRequest) -> bytes:
        grid, options = score_inputs(body)
        return write_midi(holder.events_to_midi_bytes, body.notes, beat_grid=grid, export=options)

    def score_timeline(body: ScoreRequest) -> tuple[Timeline, str]:
        """The timeline a score plays on, and what its timing comes from.

        The same timeline the MIDI is written with (see upstream `notes_to_midi`),
        which already works in transport time: stored times less the onset delay.
        """
        grid, options = score_inputs(body)
        onsets = [n.start for n in body.notes]
        resolved = resolve_grid(grid, options, onsets)
        delay = resolved.onset_delay
        earliest = min([-delay] + [t - delay for t in onsets])
        timeline = timeline_for(resolved, earliest)
        source = "tempo-map"
        if not resolved.steady:
            # The MIDI's tempo map follows smoothed, simplified beats, which can be
            # 0.1 s off the tracked ones. Notes still quantize into the same
            # measures, so time the measures by the tracked beats, as the roll
            # draws its bars and as the recording plays.
            raw = body.beat_grid.beats if body.beat_grid else None
            written = resolved.beats
            downbeat = nearest(written, resolved.first_downbeat)
            shift = round(float(timeline.beats_at(resolved.first_downbeat)))
            # Smoothing keeps one beat per tracked beat, so the indexes match.
            same = raw is not None and options.beat_scale == 1 and len(raw) == len(written)
            tracked = np.asarray(raw, dtype=float) if same else written
            timeline = Timeline(tracked, np.arange(len(tracked)) - downbeat + shift)
            source = "tracked-beats" if same else "smoothed-beats"
        return timeline, source

    def transport_seconds(body: ScoreRequest, beats: list[float]) -> list[float]:
        """Where each of `beats`, counted from the MIDI's start, plays on the transport."""
        timeline, _ = score_timeline(body)
        return [round(float(timeline.seconds_at(b)), 4) for b in beats]

    def first_note_beat(midi: bytes) -> float:
        file = mido.MidiFile(file=io.BytesIO(midi))
        ticks = []
        for track in file.tracks:
            now = 0
            for message in track:
                now += message.time
                if message.type == "note_on" and message.velocity > 0:
                    ticks.append(now)
                    break
        return min(ticks, default=0) / file.ticks_per_beat

    def trimmed_beats(body: ScoreRequest) -> float:
        """Beats a trimmed export removed from its start.

        Measured from the two MIDI files rather than worked out again here, so
        it follows whatever upstream's trimming decides.
        """
        if not body.options.trim_leading_bars:
            return 0.0
        untrimmed = body.model_copy(
            update={"options": body.options.model_copy(update={"trim_leading_bars": False})}
        )
        return first_note_beat(score_midi(untrimmed)) - first_note_beat(score_midi(body))

    def sync_data(body: ScoreRequest, musicxml: Path, score_filename: str) -> dict[str, Any]:
        """The sync document for the MusicXML file just written from `body`."""
        starts, end = score_measures(musicxml)
        timeline, source = score_timeline(body)
        trimmed = trimmed_beats(body)

        def seconds_at(quarters: list[float]) -> list[float]:
            return [round(float(timeline.seconds_at(q + trimmed)), 4) for q in quarters]

        names = body.sync or SyncNames()
        return build_sync(
            starts,
            seconds_at,
            end,
            source,
            score_filename,
            musicxml.read_bytes(),
            names.audio_filename,
            names.audio_duration,
        )

    @api.post("/score/musicxml")
    async def score_musicxml(body: ScoreRequest):
        """MusicXML from the current notes, with key and chords."""

        def build() -> bytes:
            with tempfile.TemporaryDirectory(prefix="studio-score-") as tmp:
                out = Path(tmp) / "score.musicxml"
                write_musicxml(
                    score_midi(body),
                    out,
                    body.beat_grid is not None,
                    body.key.as_key() if body.key else None,
                    body.chords,
                    _score_fretboard(body),
                )
                _name_musicxml_tracks(out, body.notes)
                _embed_musicxml_metadata(out, body)
                return out.read_bytes()

        try:
            data = await asyncio.to_thread(build)
        except MuseScoreNotFoundError as e:
            raise HTTPException(status_code=503, detail=str(e)) from e
        except MuseScoreError as e:
            raise HTTPException(status_code=500, detail=str(e)) from e
        return Response(content=data, media_type="application/vnd.recordare.musicxml+xml")

    @api.post("/score/sync")
    async def score_sync(body: ScoreRequest):
        """One engraving's MusicXML and its sync data, so the two always match."""

        def build() -> dict[str, Any]:
            with tempfile.TemporaryDirectory(prefix="studio-score-") as tmp:
                out = Path(tmp) / "score.musicxml"
                write_musicxml(
                    score_midi(body),
                    out,
                    body.beat_grid is not None,
                    body.key.as_key() if body.key else None,
                    body.chords,
                    _score_fretboard(body),
                )
                _name_musicxml_tracks(out, body.notes)
                _embed_musicxml_metadata(out, body)
                name = (body.sync.score_filename if body.sync else None) or "score.musicxml"
                # Decoded from bytes, as text mode would change the line endings
                # and with them the hash.
                return {"musicxml": out.read_bytes().decode("utf-8"), "sync": sync_data(body, out, name)}

        try:
            return await asyncio.to_thread(build)
        except MuseScoreNotFoundError as e:
            raise HTTPException(status_code=503, detail=str(e)) from e
        except MuseScoreError as e:
            raise HTTPException(status_code=500, detail=str(e)) from e

    @api.post("/score/view")
    async def score_view(body: ScoreRequest):
        """The MusicXML for the Score tab, and where each measure plays."""
        # Measure 1 must start where the MIDI does, at the recording's start.
        body = body.model_copy(
            update={"options": body.options.model_copy(update={"trim_leading_bars": False})}
        )

        def build() -> dict[str, Any]:
            with tempfile.TemporaryDirectory(prefix="studio-score-") as tmp:
                out = Path(tmp) / "score.musicxml"
                info = write_musicxml(
                    score_midi(body),
                    out,
                    body.beat_grid is not None,
                    body.key.as_key() if body.key else None,
                    body.chords,
                    _score_fretboard(body),
                ) or {}
                _name_musicxml_tracks(out, body.notes)
                _embed_musicxml_metadata(out, body)
                starts, end = score_measures(out)
                xml = out.read_text(encoding="utf-8")
            times = transport_seconds(body, starts + [end])
            return {
                "musicxml": xml,
                "measures": times[:-1],
                "end": times[-1],
                "key": info.get("key"),
                "chords": info.get("chords", 0),
                "tab": info.get("tab"),
                "diagrams": info.get("diagrams"),
            }

        try:
            return await asyncio.to_thread(build)
        except MuseScoreNotFoundError as e:
            raise HTTPException(status_code=503, detail=str(e)) from e
        except MuseScoreError as e:
            raise HTTPException(status_code=500, detail=str(e)) from e

    @api.post("/score/pdf")
    async def score_pdf(body: ScoreRequest):
        """Every sheet music file, in one zip."""

        def build() -> bytes:
            with tempfile.TemporaryDirectory(prefix="studio-score-") as tmp:
                written = write_score(
                    score_midi(body),
                    Path(tmp),
                    body.beat_grid is not None,
                    body.key.as_key() if body.key else None,
                    body.chords,
                    body.page,
                    _score_fretboard(body),
                )
                musicxml = Path(tmp) / "score.musicxml"
                if musicxml.is_file():
                    _name_musicxml_tracks(musicxml, body.notes)
                    _embed_musicxml_metadata(musicxml, body)
                    sync = Path(tmp) / "score.sync.json"
                    sync.write_text(json.dumps(sync_data(body, musicxml, musicxml.name)), encoding="utf-8")
                    written.append(sync)
                buffer = io.BytesIO()
                with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
                    for path in written:
                        archive.write(path, arcname=path.name)
                return buffer.getvalue()

        try:
            data = await asyncio.to_thread(build)
        except MuseScoreNotFoundError as e:
            raise HTTPException(status_code=503, detail=str(e)) from e
        except MuseScoreError as e:
            raise HTTPException(status_code=500, detail=str(e)) from e
        return Response(content=data, media_type="application/zip")

    @api.get("/projects/{project_id}/audio-range")
    async def audio_range(project_id: str, start: float, end: float):
        """A slice of a project's audio as WAV, for re-transcribing part of it."""
        if end <= start or start < 0:
            raise HTTPException(status_code=400, detail="choose a range with a start before its end")

        def cut() -> bytes:
            path, _ = store.audio_path(project_id)
            wav, rate = read_audio(path)
            data = np.asarray(wav, dtype=np.float32)
            piece = data[..., int(start * rate) : int(end * rate)]
            buffer = io.BytesIO()
            sf.write(buffer, piece.T if piece.ndim > 1 else piece, rate, format="WAV", subtype="FLOAT")
            return buffer.getvalue()

        try:
            return Response(content=await asyncio.to_thread(cut), media_type="audio/wav")
        except ProjectAudioMissingError as e:
            raise HTTPException(status_code=404, detail="project has no source audio") from e
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e

    @api.post("/projects")
    async def create_project(
        file: Annotated[UploadFile, File()],
        model: Annotated[str | None, Form()] = None,
        name: Annotated[str | None, Form()] = None,
    ):
        filename = file.filename or "audio"
        return await asyncio.to_thread(store.create, filename, file.file, name=name, model=model)

    @api.post("/projects/score-only")
    async def create_score_only_project(body: ScoreOnlyProjectRequest):
        return await asyncio.to_thread(store.create_score_only, body.name)

    @api.post("/projects/from-musicxml")
    async def create_project_from_musicxml(
        file: Annotated[UploadFile, File()],
        name: Annotated[str, Form()] = "Untitled score",
    ):
        filename = file.filename or "score.musicxml"
        if Path(filename).suffix.lower() not in {".xml", ".musicxml", ".mxl"}:
            raise HTTPException(status_code=400, detail="Choose a MusicXML or MXL file.")
        data = await file.read(32 * 1024 * 1024 + 1)
        try:
            parsed = await asyncio.to_thread(parse_musicxml, data, filename)
        except MusicXmlImportError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

        tempo_map = parsed["tempo_map"]
        initial_bpm = tempo_map[0]["bpm"] if tempo_map else 120.0
        if tempo_map and tempo_map[0]["beat"] > 0:
            tempo_map = [{"beat": 0.0, "bpm": initial_bpm}, *tempo_map]

        def seconds_at(beat: float) -> float:
            elapsed = 0.0
            current_beat = 0.0
            current_bpm = initial_bpm
            for change in tempo_map:
                change_beat = change["beat"]
                if change_beat <= current_beat:
                    current_bpm = change["bpm"]
                    continue
                if beat <= change_beat:
                    return elapsed + (beat - current_beat) * 60 / current_bpm
                elapsed += (change_beat - current_beat) * 60 / current_bpm
                current_beat = change_beat
                current_bpm = change["bpm"]
            return elapsed + (beat - current_beat) * 60 / current_bpm

        parts = parsed["parts"]
        tracks: list[dict[str, Any]] = []
        notes: list[dict[str, Any]] = []
        duration = 0.0
        for part in parts:
            track_id = uuid.uuid4().hex
            instrument = ("drums" if part["drums"] else f"program_{part['program']}") + f"#musicxml-{track_id[:10]}"
            tracks.append({
                "id": track_id,
                "name": part["name"],
                "instrument": instrument,
                "volume": 127,
            })
            for note in part["notes"]:
                start = seconds_at(note["start"])
                end = seconds_at(note["end"])
                notes.append({
                    "id": uuid.uuid4().hex,
                    "trackId": track_id,
                    "instrument": instrument,
                    "pitch": note["pitch"],
                    "start": start,
                    "end": end,
                    "velocity": 100,
                })
                duration = max(duration, end)

        beats = None
        if duration > 0 and math.ceil(max((part["end"] for part in parts), default=0)) <= 100_000:
            final_beat = math.ceil(max(part["end"] for part in parts))
            beats = [seconds_at(float(beat)) for beat in range(final_beat + 1)]
        grid = {
            "bpm": initial_bpm,
            "beats_per_bar": parsed["beats_per_bar"],
            "first_downbeat": 0.0,
            "onset_delay": 0.0,
            "steady": len({change["bpm"] for change in tempo_map}) <= 1,
            "beats": beats,
        }
        extension = parsed["muscriptor_metadata"]
        native_metadata = extension if _usable_native_track_payload(extension) else None
        if native_metadata:
            tracks = native_metadata["tracks"]
            notes = native_metadata["notes"]
            source = native_metadata["source"]
            source_grid = source.get("beat_grid")
            if isinstance(source_grid, dict) and isinstance(source_grid.get("bpm"), (int, float)):
                grid = source_grid
            duration = max(
                (note["end"] - (grid.get("onset_delay", 0) if isinstance(grid, dict) else 0) for note in notes),
                default=0.0,
            )
            duration = max(0.0, duration)
            meter = source.get("meter")
            key = source.get("key")
            if isinstance(meter, (int, float)) and meter > 0:
                parsed["beats_per_bar"] = meter
            if isinstance(key, dict) and isinstance(key.get("tonic"), int) and key.get("mode") in {"major", "minor"}:
                parsed["key"] = key
        project_fields = {
            "notes": notes,
            "tracks": tracks,
            "beat_grid": grid,
            "meter": parsed["beats_per_bar"],
            "time_signatures": native_metadata["source"].get("time_signatures", parsed["time_signatures"])
            if native_metadata else parsed["time_signatures"],
            "key_signatures": native_metadata["source"].get("key_signatures", parsed["key_signatures"])
            if native_metadata else parsed["key_signatures"],
            "tempo_map": native_metadata["source"].get("tempo_map", tempo_map)
            if native_metadata else tempo_map,
            "key": parsed["key"],
            "customInstruments": native_metadata["customInstruments"] if native_metadata else [],
            "soundfonts": native_metadata["soundfonts"] if native_metadata else [],
            "duration": duration,
        }
        return await asyncio.to_thread(store.create_score_only, name, **project_fields)

    @api.post("/projects/from-mustrack")
    async def create_project_from_mustrack(body: NativeTrackProjectRequest):
        native = body.track_file
        if not _usable_native_track_payload(native):
            raise HTTPException(status_code=400, detail="This is not a supported MuScriptor track file.")
        source = native["source"]
        tracks = native["tracks"]
        notes = native["notes"]
        grid = source.get("beat_grid")
        if grid is None and isinstance(source.get("tempo_bpm"), (int, float)):
            grid = {
                "bpm": source["tempo_bpm"],
                "beats_per_bar": source.get("meter") or 4,
                "first_downbeat": 0.0,
                "onset_delay": 0.0,
                "steady": True,
                "beats": None,
            }
        fields = {
            "notes": notes,
            "tracks": tracks,
            "beat_grid": grid,
            "meter": source.get("meter"),
            "key": source.get("key"),
            "tempo_map": source.get("tempo_map") or [],
            "time_signatures": source.get("time_signatures") or [],
            "key_signatures": source.get("key_signatures") or [],
            "customInstruments": native["customInstruments"],
            "soundfonts": native["soundfonts"],
            "duration": max((note["end"] for note in notes), default=0.0),
        }
        return await asyncio.to_thread(store.create_score_only, body.name, **fields)

    @api.get("/projects")
    async def list_projects():
        return await asyncio.to_thread(store.list)

    @api.post("/projects/import")
    async def import_project(file: Annotated[UploadFile, File()]):
        try:
            return await asyncio.to_thread(store.import_archive, file.file)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    @api.get("/projects/{project_id}/soundfonts/{soundfont_id}")
    async def project_soundfont(project_id: str, soundfont_id: str):
        try:
            path = await asyncio.to_thread(store.soundfont_path, project_id, soundfont_id)
        except ProjectSoundFontMissingError as e:
            raise HTTPException(status_code=404, detail="no packaged SoundFont for this project") from e
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e
        return FileResponse(path, media_type="application/octet-stream", filename=path.name)

    @api.get("/projects/{project_id}")
    async def get_project(project_id: str):
        try:
            return await asyncio.to_thread(store.get, project_id)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e

    @api.put("/projects/{project_id}")
    async def put_project(project_id: str, doc: dict[str, Any]):
        try:
            return await asyncio.to_thread(store.put, project_id, doc)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e

    @api.post("/projects/{project_id}/opened")
    async def project_opened(project_id: str):
        try:
            await asyncio.to_thread(store.mark_opened, project_id)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e
        return Response(status_code=204)

    @api.delete("/projects/{project_id}")
    async def delete_project(project_id: str):
        try:
            await asyncio.to_thread(store.delete, project_id)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e
        except ProjectInUseError as e:
            raise HTTPException(status_code=409, detail=str(e)) from e
        return Response(status_code=204)

    @api.post("/projects/{project_id}/copy")
    async def copy_project(project_id: str):
        try:
            return await asyncio.to_thread(store.copy, project_id)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e

    @api.post("/projects/{project_id}/export")
    async def export_project(
        project_id: str,
        soundfonts: Annotated[list[UploadFile] | None, File()] = None,
    ):
        assets: dict[str, tuple[str, bytes]] = {}
        for upload in soundfonts or []:
            filename = upload.filename or ""
            match = re.fullmatch(
                r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.sf[23])",
                filename,
            )
            if not match or match[1] in assets:
                raise HTTPException(status_code=400, detail="Invalid or duplicate SoundFont export asset.")
            assets[match[1]] = (match[2], await upload.read())
        try:
            data = await asyncio.to_thread(store.export_archive, project_id, assets)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e
        except ValueError as e:
            raise HTTPException(status_code=409, detail=str(e)) from e
        return Response(
            content=data,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{project_id}.muscrmxprj"'},
        )

    @api.get("/projects/{project_id}/audio")
    async def project_audio(project_id: str):
        try:
            path, media_type = await asyncio.to_thread(store.audio_path, project_id)
        except ProjectAudioMissingError as e:
            raise HTTPException(status_code=404, detail="project has no source audio") from e
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e
        return FileResponse(path, media_type=media_type)

    @api.get("/projects/{project_id}/audio.mp3")
    async def project_audio_mp3(project_id: str):
        """The original recording as MP3. An MP3 upload is sent as it is, not re-encoded."""

        def build() -> bytes:
            path, _ = store.audio_path(project_id)
            if not path.is_file():
                raise HTTPException(status_code=404, detail=f"{path.name} is missing from the project folder")
            if path.suffix.lower() == ".mp3":
                return path.read_bytes()
            wav, rate = read_audio(path)
            return encode_mp3(wav, rate)

        try:
            data = await asyncio.to_thread(build)
        except ProjectAudioMissingError as e:
            raise HTTPException(status_code=404, detail="project has no source audio") from e
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e
        return Response(content=data, media_type="audio/mpeg")

    @api.post("/audio/mp3")
    async def wav_to_mp3(request: Request):
        """Encode a WAV sent as the request body, for the synth render."""
        body = await request.body()

        def build() -> bytes:
            wav, rate = _read_wav_file(io.BytesIO(body))
            return encode_mp3(wav, rate)

        try:
            data = await asyncio.to_thread(build)
        except (wave.Error, EOFError, sf.LibsndfileError) as e:
            raise HTTPException(status_code=400, detail="not a readable WAV file") from e
        return Response(content=data, media_type="audio/mpeg")

    @api.post("/projects/{project_id}/beat-grid")
    async def beat_grid(project_id: str, body: Onsets):
        """The grid for a transcription stopped early.

        It normally arrives at the end of `/transcribe`, so a stopped run never
        gets one. `onsets` are the kept notes' streamed start times.
        """

        def detect():
            path, _ = store.audio_path(project_id)
            grid = holder.detect_beat_grid_for(read_audio(path), "best-effort")
            # Always measured: with no onsets it records 0, which /export needs.
            return None if grid is None else grid_to_json(grid.with_onset_delay(body.onsets))

        try:
            return {"beat_grid": await asyncio.to_thread(detect)}
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e

    @api.post("/projects/{project_id}/detect-instruments")
    async def detect_instruments(project_id: str):
        """Suggest instruments by transcribing a few passages (see `instruments.py`)."""
        try:
            path, _ = await asyncio.to_thread(store.audio_path, project_id)
        except ProjectNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such project") from e

        def events():
            try:
                wav, sample_rate = read_audio(path)
                for event in scan_instruments(holder, wav, sample_rate, tagger):
                    yield f"data: {json.dumps(event)}\n\n"
            except Exception as e:
                # Headers are sent by now, so the stream has to say it failed.
                yield f"data: {json.dumps({'type': 'error', 'message': str(e)})}\n\n"

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # Last, so a bad API path is a 404 rather than the page from the /studio mount.
    @api.api_route("/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
    async def unknown_api(rest: str):
        raise HTTPException(status_code=404, detail="not found")

    @app.get("/studio", include_in_schema=False)
    async def studio_root():
        return RedirectResponse("/studio/")

    app.include_router(api)

    studio_dir = studio_web or (STUDIO_WEB if STUDIO_WEB.is_dir() else PLACEHOLDER)
    app.mount("/studio", StudioFiles(directory=studio_dir, html=True), name="studio")
    if original_web is not None and Path(original_web).is_dir():
        app.mount("/", StaticFiles(directory=original_web, html=True), name="web")
    return app
