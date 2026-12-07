"""Bounded parsing of MusicXML parts into MIDI pitches and quarter-note beats."""

from __future__ import annotations

import base64
import binascii
import copy
import hashlib
import io
import json
import re
import zlib
import zipfile
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import PurePosixPath
from typing import Any

MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_XML_BYTES = 64 * 1024 * 1024
MAX_EXTENSION_BYTES = 16 * 1024 * 1024
MAX_IMPORT_NOTES = 1_000_000
MAX_IMPORT_PARTS = 512
MUSCRIPTOR_FIELD = "org.muscriptor.musicxml.v1"
_MUSICXML_DOCTYPE = re.compile(
    rb"""<!DOCTYPE\s+score-partwise\s+PUBLIC\s+(['"])(.*?)\1\s+(['"])(.*?)\3\s*>""",
    re.IGNORECASE | re.DOTALL,
)


class MusicXmlImportError(ValueError):
    pass


def _xml_bytes(data: bytes, filename: str) -> bytes:
    if not data or len(data) > MAX_FILE_BYTES:
        raise MusicXmlImportError("MusicXML file is empty or exceeds the 32 MB limit.")
    if not filename.lower().endswith(".mxl"):
        return data
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if len(entries) > 10_000:
                raise MusicXmlImportError("Compressed MusicXML contains too many archive entries.")
            if sum(entry.file_size for entry in entries) > MAX_XML_BYTES:
                raise MusicXmlImportError("Compressed MusicXML expands beyond the 64 MB limit.")
            container_info = archive.getinfo("META-INF/container.xml")
            if container_info.file_size > 1024 * 1024:
                raise MusicXmlImportError("Compressed MusicXML has an invalid score container.")
            container_xml = archive.read(container_info)
            if re.search(rb"<!\s*(DOCTYPE|ENTITY)\b", container_xml, re.IGNORECASE):
                raise MusicXmlImportError("Compressed MusicXML contains unsupported declarations.")
            container = ET.fromstring(container_xml)
            rootfile = next(
                (node for node in container.iter() if _tag(node, "rootfile")),
                None,
            )
            path = rootfile.get("full-path", "") if rootfile is not None else ""
            safe = PurePosixPath(path)
            if not path or safe.is_absolute() or ".." in safe.parts or "\\" in path:
                raise MusicXmlImportError("Compressed MusicXML has an invalid score path.")
            info = archive.getinfo(path)
            if info.file_size > MAX_XML_BYTES:
                raise MusicXmlImportError("Compressed MusicXML expands beyond the 64 MB limit.")
            return archive.read(info)
    except MusicXmlImportError:
        raise
    except (
        OSError,
        zipfile.BadZipFile,
        KeyError,
        ET.ParseError,
        RuntimeError,
        EOFError,
        NotImplementedError,
    ) as error:
        raise MusicXmlImportError("Compressed MusicXML is not a valid MXL file.") from error


def _tag(element: ET.Element, name: str) -> bool:
    return element.tag.rsplit("}", 1)[-1] == name


def _child(element: ET.Element, name: str) -> ET.Element | None:
    return next((child for child in element if _tag(child, name)), None)


def _children(element: ET.Element, name: str) -> list[ET.Element]:
    return [child for child in element if _tag(child, name)]


def _text(element: ET.Element, name: str, default: str = "") -> str:
    child = _child(element, name)
    return child.text.strip() if child is not None and child.text else default


def _reject_json_constant(value: str) -> None:
    raise ValueError(f"Invalid JSON number: {value}")


def _number(element: ET.Element, name: str, default: str = "0") -> float:
    try:
        result = float(_text(element, name, default))
    except ValueError as error:
        raise MusicXmlImportError(f"MusicXML has an invalid {name} value.") from error
    if not result == result or abs(result) == float("inf"):
        raise MusicXmlImportError(f"MusicXML has an invalid {name} value.")
    return result


def _fraction(value: int, divisions: int) -> Fraction:
    if divisions <= 0 or divisions > 1_000_000:
        raise MusicXmlImportError("MusicXML has invalid divisions.")
    return Fraction(value, divisions)


def _midi_pitch(note: ET.Element, *, drums: bool, drum_map: dict[str, int]) -> int | None:
    pitch = _child(note, "pitch")
    if pitch is not None:
        step = _text(pitch, "step")
        try:
            octave = int(_text(pitch, "octave"))
            alter = round(_number(pitch, "alter"))
        except (ValueError, MusicXmlImportError) as error:
            raise MusicXmlImportError("MusicXML has an invalid note pitch.") from error
        steps = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
        if step not in steps:
            return None
        value = (octave + 1) * 12 + steps[step] + alter
        return value if 0 <= value <= 127 else None
    if not drums or _child(note, "unpitched") is None:
        return None
    instrument = _child(note, "instrument")
    instrument_id = instrument.get("id", "") if instrument is not None else ""
    if instrument_id in drum_map:
        return drum_map[instrument_id]
    unpitched = _child(note, "unpitched")
    assert unpitched is not None
    step = _text(unpitched, "display-step")
    octave = _text(unpitched, "display-octave")
    steps = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    if step not in steps or not octave:
        return None
    try:
        value = (int(octave) + 1) * 12 + steps[step]
    except ValueError as error:
        raise MusicXmlImportError("MusicXML has an invalid percussion pitch.") from error
    return value if 0 <= value <= 127 else None


def _key_info(key: ET.Element) -> dict[str, Any]:
    try:
        fifths = int(_text(key, "fifths", "0"))
    except ValueError as error:
        raise MusicXmlImportError("MusicXML has an invalid key signature.") from error
    mode = _text(key, "mode", "major").lower()
    if not -7 <= fifths <= 7:
        raise MusicXmlImportError("MusicXML has an invalid key signature.")
    result: dict[str, Any] = {"fifths": fifths, "mode": mode}
    if mode in {"major", "minor"}:
        result["tonic"] = (fifths * 7 - (3 if mode == "minor" else 0)) % 12
    else:
        result["tonic"] = None
    return result


def _time_info(time: ET.Element) -> dict[str, Any] | None:
    beats = _child(time, "beats")
    beat_type = _child(time, "beat-type")
    if beats is None or beat_type is None or not beats.text or not beat_type.text:
        return None
    try:
        numerator = sum(int(value) for value in beats.text.split("+"))
        denominator = int(beat_type.text)
    except ValueError as error:
        raise MusicXmlImportError("MusicXML has an invalid time signature.") from error
    if numerator < 1 or numerator > 1024 or denominator < 1 or denominator > 1024:
        raise MusicXmlImportError("MusicXML has an invalid time signature.")
    return {"beats": numerator, "beat_type": denominator}


def _metronome_qpm(metronome: ET.Element) -> float | None:
    unit = _text(metronome, "beat-unit")
    per_minute = _number(metronome, "per-minute", "0")
    values = {"maxima": 32, "long": 16, "breve": 8, "whole": 4, "half": 2, "quarter": 1,
              "eighth": 0.5, "16th": 0.25, "32nd": 0.125, "64th": 0.0625}
    if unit not in values or per_minute <= 0:
        return None
    unit_beats = values[unit]
    addition = unit_beats / 2
    for _ in _children(metronome, "beat-unit-dot"):
        unit_beats += addition
        addition /= 2
    return per_minute * unit_beats


def _score_signature(result: dict[str, Any]) -> str:
    canonical = {
        "parts": [
            {
                "id": part["id"],
                "name": part["name"],
                "program": part["program"],
                "drums": part["drums"],
                "notes": [
                    [note["pitch"], round(note["start"], 8), round(note["end"], 8)]
                    for note in part["notes"]
                ],
            }
            for part in result["parts"]
        ],
        "tempo_map": [[round(item["beat"], 8), round(item["bpm"], 8)] for item in result["tempo_map"]],
        "time_signatures": result["time_signatures"],
        "key_signatures": result["key_signatures"],
    }
    return hashlib.sha256(
        json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _read_extension(root: ET.Element) -> dict[str, Any] | None:
    for item in root.iter():
        if not _tag(item, "miscellaneous-field") or item.get("name") != MUSCRIPTOR_FIELD:
            continue
        encoded = item.text or ""
        if len(encoded) > MAX_EXTENSION_BYTES * 2:
            return None
        try:
            compressed = base64.b64decode(encoded, validate=True)
            inflater = zlib.decompressobj()
            raw = inflater.decompress(compressed, MAX_EXTENSION_BYTES + 1)
            if len(raw) > MAX_EXTENSION_BYTES or inflater.unconsumed_tail:
                return None
            raw += inflater.flush(MAX_EXTENSION_BYTES + 1 - len(raw))
            if len(raw) > MAX_EXTENSION_BYTES or not inflater.eof or inflater.unused_data:
                return None
            value = json.loads(raw, parse_constant=_reject_json_constant)
        except (ValueError, binascii.Error, zlib.error, json.JSONDecodeError):
            return None
        if (
            not isinstance(value, dict)
            or value.get("format") != "muscriptor-track"
            or value.get("version") != 1
            or not isinstance(value.get("tracks"), list)
            or not isinstance(value.get("notes"), list)
            or len(value["tracks"]) > 512
            or len(value["notes"]) > 1_000_000
            or not isinstance(value.get("score_signature"), str)
            or not isinstance(value.get("part_track_ids"), list)
            or len(value["part_track_ids"]) > MAX_IMPORT_PARTS
        ):
            return None
        track_ids = {
            track.get("id")
            for track in value["tracks"]
            if isinstance(track, dict) and isinstance(track.get("id"), str)
        }
        mapped = [track_id for track_id in value["part_track_ids"] if track_id is not None]
        if (
            any(track_id is not None and (not isinstance(track_id, str) or track_id not in track_ids)
                for track_id in value["part_track_ids"])
            or len(set(mapped)) != len(mapped)
        ):
            return None
        return value
    return None


def embed_muscriptor_metadata(
    xml: bytes,
    metadata: dict[str, Any],
    part_track_ids: list[str | None],
) -> bytes:
    """Add a bounded, versioned extension without changing standard score data."""
    try:
        if re.search(rb"<!\s*ENTITY\b", xml, re.IGNORECASE):
            return xml
        safe_xml = xml
        declaration = _MUSICXML_DOCTYPE.search(xml)
        if declaration is not None:
            public_id = declaration.group(2).lower()
            system_id = declaration.group(4).lower()
            if public_id.startswith(b"-//recordare//dtd musicxml ") and b"/dtds/partwise.dtd" in system_id:
                safe_xml = _MUSICXML_DOCTYPE.sub(b"", xml, count=1)
        root = ET.fromstring(safe_xml)
        if not _tag(root, "score-partwise"):
            return xml
        parsed = parse_musicxml(safe_xml)
        payload = {
            **metadata,
            "score_signature": _score_signature(parsed),
            "part_track_ids": part_track_ids,
        }
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(raw) > MAX_EXTENSION_BYTES:
            return xml
        encoded = base64.b64encode(zlib.compress(raw, level=9)).decode("ascii")
        identification = _child(root, "identification")
        if identification is None:
            identification = ET.Element("identification")
            insertion = 0
            for index, child in enumerate(root):
                if _tag(child, "work") or _tag(child, "movement-number") or _tag(child, "movement-title"):
                    insertion = index + 1
            root.insert(insertion, identification)
        miscellaneous = _child(identification, "miscellaneous")
        if miscellaneous is None:
            miscellaneous = ET.SubElement(identification, "miscellaneous")
        for field in list(miscellaneous):
            if _tag(field, "miscellaneous-field") and field.get("name") == MUSCRIPTOR_FIELD:
                miscellaneous.remove(field)
        field = ET.SubElement(miscellaneous, "miscellaneous-field", {"name": MUSCRIPTOR_FIELD})
        field.text = encoded
        return ET.tostring(root, encoding="utf-8", xml_declaration=True)
    except (ET.ParseError, MusicXmlImportError, TypeError, ValueError, OverflowError):
        return xml


def parse_musicxml(data: bytes, filename: str = "score.musicxml") -> dict[str, Any]:
    """Parse score-partwise notes, preserving parts, voices, ties and score timing maps."""
    xml = _xml_bytes(data, filename)
    if len(xml) > MAX_XML_BYTES or re.search(rb"<!\s*(DOCTYPE|ENTITY)\b", xml, re.IGNORECASE):
        raise MusicXmlImportError("MusicXML contains unsupported declarations or is too large.")
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as error:
        raise MusicXmlImportError("MusicXML could not be parsed.") from error
    if _tag(root, "score-timewise"):
        root = _partwise_from_timewise(root)
    if not _tag(root, "score-partwise"):
        raise MusicXmlImportError("Unsupported MusicXML score structure.")

    definitions: dict[str, dict[str, Any]] = {}
    for item in root.iter():
        if not _tag(item, "score-part"):
            continue
        program = None
        channel = None
        drum_map: dict[str, int] = {}
        for midi in item.iter():
            if _tag(midi, "midi-program"):
                try:
                    program = max(0, min(127, int(midi.text or "1") - 1))
                except ValueError as error:
                    raise MusicXmlImportError("MusicXML has an invalid MIDI program.") from error
            elif _tag(midi, "midi-channel"):
                try:
                    channel = int(midi.text or "1")
                except ValueError as error:
                    raise MusicXmlImportError("MusicXML has an invalid MIDI channel.") from error
            elif _tag(midi, "midi-instrument"):
                unpitched = _child(midi, "midi-unpitched")
                instrument = midi.get("id", "")
                try:
                    value = int(unpitched.text or "0") - 1 if unpitched is not None else -1
                except ValueError as error:
                    raise MusicXmlImportError("MusicXML has an invalid percussion pitch.") from error
                if instrument and 0 <= value <= 127:
                    drum_map[instrument] = value
        definitions[item.get("id", "")] = {
            "name": _text(item, "part-name", f"Part {item.get('id', '')}").strip() or "Part",
            "program": program if program is not None else 0,
            "drums": channel == 10 or bool(drum_map),
            "drum_map": drum_map,
        }

    xml_parts = [node for node in root if _tag(node, "part")]
    if len(xml_parts) > MAX_IMPORT_PARTS:
        raise MusicXmlImportError("MusicXML contains too many parts.")
    result_parts: list[dict[str, Any]] = []
    tempo_map: list[dict[str, float]] = []
    time_signatures: list[dict[str, Any]] = []
    key_signatures: list[dict[str, Any]] = []
    measures: list[dict[str, Any]] = []
    initial_time_signature: dict[str, int] | None = None
    initial_key: dict[str, Any] | None = None

    imported_note_count = 0
    for part_index, part in enumerate(xml_parts):
        info = definitions.get(part.get("id", ""), {
            "name": "Part", "program": 0, "drums": False, "drum_map": {},
        })
        divisions = 1
        numerator, denominator = 4, 4
        beat_offset = Fraction(0)
        transpose = 0
        part_is_percussion = info["drums"]
        notes: list[dict[str, Any]] = []
        ties: dict[tuple[str, str, str, int], dict[str, Any]] = {}
        max_end = Fraction(0)

        for measure_index, measure in enumerate(node for node in part if _tag(node, "measure")):
            measure_start = beat_offset
            cursor = Fraction(0)
            latest_start: dict[str, Fraction] = {}
            furthest = Fraction(0)
            for element in measure:
                if _tag(element, "attributes"):
                    value = _text(element, "divisions")
                    if value:
                        try:
                            divisions = int(value)
                        except ValueError as error:
                            raise MusicXmlImportError("MusicXML has invalid divisions.") from error
                        if divisions <= 0 or divisions > 1_000_000:
                            raise MusicXmlImportError("MusicXML has invalid divisions.")
                    time = _child(element, "time")
                    if time is not None:
                        signature = _time_info(time)
                        if signature is not None:
                            numerator, denominator = signature["beats"], signature["beat_type"]
                            item = {"beat": float(beat_offset + cursor), **signature}
                            if not time_signatures or time_signatures[-1] != item:
                                time_signatures.append(item)
                            if initial_time_signature is None:
                                initial_time_signature = signature
                    key = _child(element, "key")
                    if key is not None:
                        info_key = _key_info(key)
                        item = {"beat": float(beat_offset + cursor), **info_key}
                        if not key_signatures or key_signatures[-1] != item:
                            key_signatures.append(item)
                        if initial_key is None and info_key["tonic"] is not None:
                            initial_key = {"tonic": info_key["tonic"], "mode": info_key["mode"]}
                    trans = _child(element, "transpose")
                    if trans is not None:
                        transpose = round(_number(trans, "chromatic")) + 12 * round(
                            _number(trans, "octave-change")
                        )
                elif _tag(element, "direction"):
                    position = cursor
                    offset = _child(element, "offset")
                    if offset is not None:
                        try:
                            position += _fraction(int(offset.text or "0"), divisions)
                        except ValueError as error:
                            raise MusicXmlImportError("MusicXML has an invalid direction offset.") from error
                    for sound in element.iter():
                        if _tag(sound, "sound") and sound.get("tempo"):
                            try:
                                bpm = float(sound.get("tempo", ""))
                            except ValueError as error:
                                raise MusicXmlImportError("MusicXML has an invalid tempo.") from error
                            if bpm > 0 and bpm <= 1000:
                                tempo_map.append({"beat": float(beat_offset + position), "bpm": bpm})
                    for metronome in (n for n in element.iter() if _tag(n, "metronome")):
                        bpm = _metronome_qpm(metronome)
                        if bpm is not None and bpm <= 1000:
                            tempo_map.append({"beat": float(beat_offset + position), "bpm": bpm})
                elif _tag(element, "backup") or _tag(element, "forward"):
                    try:
                        amount = _fraction(int(_text(element, "duration", "0")), divisions)
                    except ValueError as error:
                        raise MusicXmlImportError("MusicXML has an invalid cursor duration.") from error
                    if _tag(element, "backup"):
                        cursor = max(Fraction(0), cursor - amount)
                    else:
                        cursor += amount
                        furthest = max(furthest, cursor)
                elif _tag(element, "note"):
                    if _child(element, "grace") is not None:
                        continue
                    try:
                        duration = _fraction(int(_text(element, "duration", "0")), divisions)
                    except ValueError as error:
                        raise MusicXmlImportError("MusicXML has an invalid note duration.") from error
                    if duration < 0:
                        raise MusicXmlImportError("MusicXML has an invalid note duration.")
                    voice = _text(element, "voice", "1")
                    instrument = _child(element, "instrument")
                    instrument_id = instrument.get("id", "") if instrument is not None else ""
                    is_chord = _child(element, "chord") is not None
                    onset = latest_start.get(voice, cursor) if is_chord else cursor
                    if not is_chord:
                        latest_start[voice] = onset
                        cursor += duration
                    furthest = max(furthest, cursor, onset + duration)
                    note_is_percussion = info["drums"] or _child(element, "unpitched") is not None
                    part_is_percussion = part_is_percussion or note_is_percussion
                    pitch = _midi_pitch(element, drums=note_is_percussion, drum_map=info["drum_map"])
                    if pitch is None:
                        continue
                    if not note_is_percussion:
                        pitch += transpose
                    if not 0 <= pitch <= 127:
                        continue
                    staff = _text(element, "staff", "1")
                    tie_types = {
                        node.get("type")
                        for node in element.iter()
                        if _tag(node, "tie") or _tag(node, "tied")
                    }
                    tie_key = (voice, staff, instrument_id, pitch)
                    start = beat_offset + onset
                    end = start + duration
                    existing = ties.get(tie_key) if "stop" in tie_types else None
                    if existing is not None:
                        existing["end"] = float(end)
                        if "start" not in tie_types:
                            ties.pop(tie_key, None)
                    else:
                        imported_note_count += 1
                        if imported_note_count > MAX_IMPORT_NOTES:
                            raise MusicXmlImportError("MusicXML contains more than one million notes.")
                        imported = {
                            "pitch": pitch,
                            "start": float(start),
                            "end": float(end),
                        }
                        notes.append(imported)
                        if "start" in tie_types:
                            ties[tie_key] = imported
                    max_end = max(max_end, end)

            measured_beats = furthest
            declared_beats = Fraction(numerator * 4, denominator)
            measure_beats = measured_beats if measure.get("implicit") == "yes" else max(measured_beats, declared_beats)
            measure_end = measure_start + measure_beats
            if part_index == 0:
                measures.append({
                    "number": measure.get("number", str(measure_index + 1)),
                    "index": measure_index + 1,
                    "start": float(measure_start),
                    "end": float(measure_end),
                    "implicit": measure.get("implicit") == "yes",
                })
            beat_offset += measure_beats

        if notes:
            result_parts.append({
                "id": part.get("id", ""),
                "name": info["name"],
                "program": info["program"],
                "drums": part_is_percussion,
                "notes": notes,
                "end": float(max_end),
            })
    if not result_parts:
        raise MusicXmlImportError("MusicXML contains no supported pitched or percussion notes to import.")

    # Identical score-wide attributes commonly occur once in every part.
    tempo_map.sort(key=lambda item: item["beat"])
    unique_tempos: list[dict[str, float]] = []
    for item in tempo_map:
        if unique_tempos and abs(unique_tempos[-1]["beat"] - item["beat"]) < 1e-8:
            unique_tempos[-1] = item
        elif not unique_tempos or item != unique_tempos[-1]:
            unique_tempos.append(item)
    time_signatures = _unique_map(time_signatures)
    key_signatures = _unique_map(key_signatures)
    result: dict[str, Any] = {
        "parts": result_parts,
        "beats_per_bar": max(0.25, initial_time_signature["beats"] * 4 / initial_time_signature["beat_type"])
        if initial_time_signature else 4,
        "time_signature": initial_time_signature,
        "time_signatures": time_signatures,
        "key": initial_key,
        "key_signatures": key_signatures,
        "tempo_map": unique_tempos,
        "measures": measures,
        "muscriptor_metadata": None,
    }
    metadata = _read_extension(root)
    if (
        metadata is not None
        and len(metadata["part_track_ids"]) == len(result_parts)
        and metadata["score_signature"] == _score_signature(result)
    ):
        result["muscriptor_metadata"] = metadata
        for index, part in enumerate(result_parts):
            if index < len(metadata["part_track_ids"]):
                track_id = metadata["part_track_ids"][index]
                if isinstance(track_id, str):
                    part["track_id"] = track_id
    return result


def _partwise_from_timewise(root: ET.Element) -> ET.Element:
    namespace = root.tag[:root.tag.rfind("}") + 1] if "}" in root.tag else ""
    converted = ET.Element(f"{namespace}score-partwise", root.attrib)
    for child in root:
        if not _tag(child, "measure"):
            converted.append(copy.deepcopy(child))
    parts = {
        item.get("id", ""): ET.Element(f"{namespace}part", {"id": item.get("id", "")})
        for item in root.iter()
        if _tag(item, "score-part")
    }
    for measure in (child for child in root if _tag(child, "measure")):
        content = {
            part_data.get("id", ""): part_data
            for part_data in measure if _tag(part_data, "part")
        }
        for part_id, part in parts.items():
            measure_copy = ET.Element(f"{namespace}measure", measure.attrib)
            for element in content.get(part_id, ()):
                measure_copy.append(copy.deepcopy(element))
            part.append(measure_copy)
    for part in parts.values():
        converted.append(part)
    return converted


def _unique_map(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for item in sorted(items, key=lambda value: value["beat"]):
        if result and result[-1]["beat"] == item["beat"]:
            result[-1] = item
        elif not result or item != result[-1]:
            result.append(item)
    return result
