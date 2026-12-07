"""Tracks split from one instrument, such as `acoustic_guitar#2`.

A note's `instrument` names its track, so a split track only needs a new name.
That name doesn't mean a sound, though, so anything asking what a track sounds
like goes through `base_instrument`.
"""

from __future__ import annotations

import io
from collections.abc import Callable
from typing import Any

import mido

from muscriptor.server import ExportNote, export_events
from muscriptor.tokenizer.mt3 import MT3_FULL_PLUS_GROUP_NAMES, get_group_program_map

DRUMS = "drums"
SPLIT_MARK = "#"

_GROUP_PROGRAMS = get_group_program_map(
    "MT3_FULL_PLUS", misc_programs="SINGLETON_GROUPS", is_mt3=True
)


def base_instrument(name: str) -> str:
    """The instrument a track plays: `acoustic_guitar#2` plays `acoustic_guitar`."""
    return name.split(SPLIT_MARK, 1)[0]


def track_title(name: str) -> str:
    """The track's name in a file: `acoustic_guitar#2` is "acoustic guitar 2"."""
    return name.replace("_", " ").replace(SPLIT_MARK, " ")


def _is_split(name: str) -> bool:
    return SPLIT_MARK in name


def _program(name: str) -> int:
    """The MIDI program upstream writes for `name`."""
    base = base_instrument(name)
    if base.startswith("program_"):
        program = int(base.removeprefix("program_"))
        if not 0 <= program <= 127:
            raise ValueError(f"invalid MIDI program: {program}")
        return program
    return _GROUP_PROGRAMS[MT3_FULL_PLUS_GROUP_NAMES[base]][0]


def _restored(midi: bytes, stand_ins: dict[int, str]) -> bytes:
    """`midi` with each stand-in program's track given its real program and name."""
    file = mido.MidiFile(file=io.BytesIO(midi))
    for track in file.tracks:
        names = [m.name for m in track if m.type == "track_name"]
        wanted = next(
            (s for number, s in stand_ins.items() if f"program {number}" in names),
            None,
        )
        if wanted is None:
            continue
        for at, message in enumerate(track):
            if message.type == "track_name":
                track[at] = message.copy(name=track_title(wanted))
            elif message.type == "program_change":
                track[at] = message.copy(program=_program(base_instrument(wanted)))
    out = io.BytesIO()
    file.save(file=out)
    return out.getvalue()


def _with_track_settings(midi: bytes, notes: list[ExportNote]) -> bytes:
    """Write per-track CC7, attack velocity, fallback program and display name."""
    volumes: dict[str, int] = {}
    names: dict[str, str] = {}
    programs: dict[str, int] = {}
    velocities: dict[str, dict[int, list[tuple[float, int, int]]]] = {}
    for index, note in enumerate(notes):
        title = track_title(note.instrument)
        volume = int(getattr(note, "volume", 127))
        custom_name = getattr(note, "track_name", None)
        program = getattr(note, "midi_program", None)
        if title in volumes and volumes[title] != volume:
            raise ValueError(f"track {title!r} has inconsistent volume values")
        if custom_name is not None and title in names and names[title] != custom_name:
            raise ValueError(f"track {title!r} has inconsistent display names")
        if program is not None and title in programs and programs[title] != program:
            raise ValueError(f"track {title!r} has inconsistent fallback programs")
        volumes[title] = volume
        if custom_name is not None:
            names[title] = custom_name
        if program is not None:
            programs[title] = int(program)
        velocities.setdefault(title, {}).setdefault(note.pitch, []).append(
            (note.start, index, int(getattr(note, "velocity", 100)))
        )
    for by_pitch in velocities.values():
        for entries in by_pitch.values():
            entries.sort()
    file = mido.MidiFile(file=io.BytesIO(midi))
    changed = False
    for track in file.tracks:
        name = next((message.name for message in track if message.type == "track_name"), None)
        volume = volumes.get(name or "")
        if volume is None and name not in names and name not in programs:
            continue
        if volume is not None and volume != 127:
            channel = next(
                (message.channel for message in track if message.type in ("program_change", "note_on")),
                9 if name == "drums" else 0,
            )
            insert_at = next(
                (i + 1 for i, message in enumerate(track) if message.type == "track_name"),
                0,
            )
            track.insert(
                insert_at,
                mido.Message("control_change", channel=channel, control=7, value=volume, time=0),
            )
            changed = True
        program = programs.get(name or "")
        if program is not None:
            for index, message in enumerate(track):
                if message.type == "program_change" and message.program != program:
                    track[index] = message.copy(program=program)
                    changed = True
        display_name = names.get(name or "")
        if display_name is not None:
            for index, message in enumerate(track):
                if message.type == "track_name" and message.name != display_name:
                    track[index] = message.copy(name=display_name)
                    changed = True
        track_velocities = velocities.get(name or "", {})
        seen: dict[int, int] = {}
        for index, message in enumerate(track):
            if message.type != "note_on" or message.velocity == 0:
                continue
            pitch = message.note
            offset = seen.get(pitch, 0)
            choices = track_velocities.get(pitch, [])
            if offset >= len(choices):
                continue
            velocity = choices[offset][2]
            seen[pitch] = offset + 1
            if velocity != message.velocity:
                track[index] = message.copy(velocity=velocity)
                changed = True
    if not changed:
        return midi
    out = io.BytesIO()
    file.save(file=out)
    return out.getvalue()


def write_midi(write: Callable[..., bytes], notes: list[ExportNote], **options: Any) -> bytes:
    """The MIDI for `notes`, written by `events_to_midi_bytes` (`write`).

    Upstream keeps one track per program, so a split track goes in as an unused
    program, which keeps it apart, and gets its real one back afterwards.
    """
    split = sorted({n.instrument for n in notes if _is_split(n.instrument)})
    if not split:
        return _with_track_settings(write(iter(export_events(notes)), **options), notes)
    taken = {
        _program(n.instrument)
        for n in notes
        if not _is_split(n.instrument) and n.instrument != DRUMS
    }
    spare = (program for program in range(128) if program not in taken)
    numbers = {name: next(spare) for name in split}
    stood_in = [
        n.model_copy(update={"instrument": f"program_{numbers[n.instrument]}"})
        if n.instrument in numbers
        else n
        for n in notes
    ]
    midi = write(iter(export_events(stood_in)), **options)
    return _with_track_settings(_restored(midi, {number: name for name, number in numbers.items()}), notes)
