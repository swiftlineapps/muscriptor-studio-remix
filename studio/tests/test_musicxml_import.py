import io
import zipfile

import pytest

from studio.musicxml_import import (
    MusicXmlImportError,
    embed_muscriptor_metadata,
    parse_musicxml,
)


def xml(parts: str) -> bytes:
    return f"""<score-partwise>
      <part-list>
        <score-part id="P1"><part-name>Flute</part-name><midi-instrument id="I1">
          <midi-channel>1</midi-channel><midi-program>74</midi-program>
        </midi-instrument></score-part>
        <score-part id="P2"><part-name>Ukulele</part-name><midi-instrument id="I2">
          <midi-channel>2</midi-channel><midi-program>25</midi-program>
        </midi-instrument></score-part>
      </part-list>{parts}</score-partwise>""".encode()


def test_imports_multiple_parts_with_chords_rests_and_voices():
    source = xml(
        """<part id="P1"><measure number="1"><attributes><divisions>4</divisions>
        <time><beats>3</beats><beat-type>4</beat-type></time>
        <key><fifths>1</fifths><mode>major</mode></key></attributes>
        <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice></note>
        <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice></note>
        <note><rest/><duration>2</duration><voice>1</voice></note>
        <backup><duration>4</duration></backup>
        <note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice></note>
        </measure></part>
        <part id="P2"><measure number="1"><attributes><divisions>4</divisions></attributes>
        <note><pitch><step>C</step><octave>4</octave></pitch><duration>12</duration><voice>1</voice></note>
        </measure></part>"""
    )
    result = parse_musicxml(source)
    flute, uke = result["parts"]
    assert (flute["name"], flute["program"]) == ("Flute", 73)
    assert [(n["pitch"], n["start"], n["end"]) for n in flute["notes"]] == [
        (60, 0, 0.5), (64, 0, 0.5), (55, 0, 1),
    ]
    assert (uke["name"], uke["program"], uke["notes"][0]["end"]) == ("Ukulele", 24, 3)
    assert result["beats_per_bar"] == 3
    assert result["time_signature"] == {"beats": 3, "beat_type": 4}
    assert result["key"] == {"tonic": 7, "mode": "major"}


def test_reconstructs_ties_across_measures():
    result = parse_musicxml(xml(
        """<part id="P1">
        <measure number="1"><attributes><divisions>4</divisions></attributes>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration>
            <tie type="start"/><voice>1</voice></note></measure>
        <measure number="2"><note><pitch><step>C</step><octave>4</octave></pitch>
          <duration>2</duration><tie type="stop"/><voice>1</voice></note></measure>
        </part>"""
    ))
    assert result["parts"][0]["notes"] == [{"pitch": 60, "start": 0, "end": 4.5}]


def test_imports_compressed_musicxml_without_extracting():
    source = xml("""<part id="P1"><measure><attributes><divisions>1</divisions></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
      </measure></part>""")
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as zipped:
        zipped.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="scores/main.xml"/></rootfiles></container>')
        zipped.writestr("scores/main.xml", source)
    assert parse_musicxml(archive.getvalue(), "score.mxl")["parts"][0]["notes"][0]["pitch"] == 60


def test_rejects_mxl_path_traversal_and_entities():
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as zipped:
        zipped.writestr("META-INF/container.xml", '<container><rootfile full-path="../score.xml"/></container>')
        zipped.writestr("../score.xml", "<score-partwise/>")
    with pytest.raises(MusicXmlImportError, match="invalid score path"):
        parse_musicxml(archive.getvalue(), "unsafe.mxl")
    with pytest.raises(MusicXmlImportError, match="unsupported declarations"):
        parse_musicxml(b'<!DOCTYPE score [<!ENTITY x "x">]><score-partwise/>')


def test_imports_tempo_meter_key_changes_tuplet_timing_and_written_pitch():
    result = parse_musicxml(xml(
        """<part id="P1"><measure number="1" implicit="yes">
          <attributes><divisions>12</divisions><time><beats>6</beats><beat-type>8</beat-type></time>
            <key><fifths>2</fifths><mode>major</mode></key>
            <transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>
          <direction><sound tempo="120"/></direction>
          <note><pitch><step>D</step><octave>4</octave></pitch><duration>3</duration>
            <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
        </measure><measure number="2"><attributes><time><beats>3</beats><beat-type>4</beat-type></time>
          <key><fifths>-1</fifths><mode>minor</mode></key></attributes>
          <direction><direction-type><metronome><beat-unit>half</beat-unit>
            <per-minute>60</per-minute></metronome></direction-type></direction>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>12</duration></note>
        </measure></part>"""
    ))
    part = result["parts"][0]
    assert part["notes"] == [
        {"pitch": 60, "start": 0.0, "end": 0.25},
        {"pitch": 58, "start": 0.25, "end": 1.25},
    ]
    assert result["tempo_map"] == [{"beat": 0.0, "bpm": 120.0}, {"beat": 0.25, "bpm": 120.0}]
    assert result["time_signature"] == {"beats": 6, "beat_type": 8}
    assert result["time_signatures"] == [
        {"beat": 0.0, "beats": 6, "beat_type": 8},
        {"beat": 0.25, "beats": 3, "beat_type": 4},
    ]
    assert result["key_signatures"][1]["tonic"] == 2
    assert result["measures"][0] == {
        "number": "1", "index": 1, "start": 0.0, "end": 0.25, "implicit": True,
    }


def test_imports_unpitched_percussion_and_notation_ties():
    source = b"""<score-partwise><part-list><score-part id="P1"><part-name>Drums</part-name>
      <score-instrument id="I1"><instrument-name>Kick</instrument-name></score-instrument>
      <midi-instrument id="I1"><midi-channel>10</midi-channel><midi-unpitched>36</midi-unpitched></midi-instrument>
      </score-part></part-list><part id="P1"><measure><attributes><divisions>2</divisions></attributes>
      <note><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched>
        <duration>2</duration><instrument id="I1"/><notations><tied type="start"/></notations></note>
      </measure><measure><note><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched>
        <duration>2</duration><instrument id="I1"/><notations><tied type="stop"/></notations></note></measure>
      </part></score-partwise>"""
    part = parse_musicxml(source)["parts"][0]
    assert part["drums"] is True
    assert part["notes"] == [{"pitch": 35, "start": 0.0, "end": 5.0}]


def test_versioned_muscriptor_metadata_round_trips_only_for_matching_score():
    source = xml(
        """<part id="P1"><measure><attributes><divisions>1</divisions></attributes>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
        </measure></part>"""
    )
    metadata = {
        "format": "muscriptor-track",
        "version": 1,
        "source": {"tempo_bpm": 120},
        "tracks": [{"id": "stable-track", "name": "Flute"}],
        "notes": [{"id": "stable-note", "trackId": "stable-track", "velocity": 63}],
        "customInstruments": [],
        "soundfonts": [],
    }
    roundtrip = embed_muscriptor_metadata(source, metadata, ["stable-track"])
    result = parse_musicxml(roundtrip)
    assert result["parts"][0]["track_id"] == "stable-track"
    assert result["muscriptor_metadata"]["notes"][0]["velocity"] == 63
    edited = roundtrip.replace(b"<step>C</step>", b"<step>D</step>")
    assert parse_musicxml(edited)["muscriptor_metadata"] is None


def test_export_metadata_handles_musescore_doctype_without_relaxing_external_import():
    source = xml(
        """<part id="P1"><measure><attributes><divisions>1</divisions></attributes>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
        </measure></part>"""
    )
    doctype = (
        b'<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" '
        b'"http://www.musicxml.org/dtds/partwise.dtd">'
    )
    with pytest.raises(MusicXmlImportError, match="unsupported declarations"):
        parse_musicxml(doctype + source)
    metadata = {
        "format": "muscriptor-track",
        "version": 1,
        "source": {},
        "tracks": [{"id": "track-stable"}],
        "notes": [],
        "customInstruments": [],
        "soundfonts": [],
    }
    roundtrip = embed_muscriptor_metadata(doctype + source, metadata, ["track-stable"])
    assert parse_musicxml(roundtrip)["parts"][0]["track_id"] == "track-stable"


def test_imports_tempo_map_as_elapsed_seconds():
    result = parse_musicxml(xml(
        """<part id="P1"><measure><attributes><divisions>1</divisions></attributes>
          <direction><sound tempo="120"/></direction>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
          <direction><offset>-1</offset><sound tempo="60"/></direction>
          <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
        </measure></part>"""
    ))
    assert result["tempo_map"] == [{"beat": 0.0, "bpm": 120.0}, {"beat": 1.0, "bpm": 60.0}]


def test_imports_timewise_musicxml():
    source = b"""<score-timewise><part-list><score-part id="P1"><part-name>Flute</part-name>
      </score-part></part-list><measure number="1"><part id="P1">
      <attributes><divisions>2</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration></note>
      </part></measure><measure number="2"><part id="P1">
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration></note>
      </part></measure></score-timewise>"""
    part = parse_musicxml(source)["parts"][0]
    assert part["notes"] == [
        {"pitch": 67, "start": 0.0, "end": 1.0},
        {"pitch": 69, "start": 3.0, "end": 5.0},
    ]
