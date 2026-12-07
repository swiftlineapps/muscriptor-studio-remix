import hashlib
import io
import json
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

import mido
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from muscriptor.utils.sheets import MuseScoreNotFoundError
from studio.app import create_studio_app
from studio.models import SwitchableModel, make_exporter
from studio.musicxml_import import parse_musicxml
from studio.tests.test_app import wav_bytes

GRID = {"bpm": 120, "beats_per_bar": 4, "first_downbeat": 0, "onset_delay": 0.0, "steady": True}
NOTES = [{"instrument": "acoustic_piano", "pitch": 60, "start": 0.0, "end": 1.0}]


@pytest.fixture(scope="module")
def exporter():
    return make_exporter()


@pytest.fixture
def client(tmp_path, exporter):
    holder = SwitchableModel(
        loader=lambda s, d: None, free=lambda: None, exporter=exporter, weights={}
    )
    return TestClient(create_studio_app(holder, data_dir=tmp_path, tagger=None))


def body(**extra):
    return {"notes": NOTES, "beat_grid": GRID, **extra}


class TestMusicXml:
    def test_import_musicxml_returns_all_parts(self, client):
        source = b"""<score-partwise><part-list><score-part id="P1"><part-name>Flute</part-name>
          <midi-instrument id="I1"><midi-program>74</midi-program></midi-instrument>
          </score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions>
          <time><beats>3</beats><beat-type>4</beat-type></time>
          <key><fifths>-3</fifths><mode>minor</mode></key></attributes>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration>
          </note></measure></part></score-partwise>"""
        response = client.post(
            "/studio/api/import/musicxml",
            files={"file": ("score.musicxml", source, "application/xml")},
        )
        assert response.status_code == 200
        assert response.json()["parts"][0]["name"] == "Flute"
        assert response.json()["parts"][0]["notes"] == [{"pitch": 60, "start": 0, "end": 2}]
        assert response.json()["time_signature"] == {"beats": 3, "beat_type": 4}
        assert response.json()["key"] == {"tonic": 0, "mode": "minor"}

    def test_creates_score_only_project_from_musicxml_with_tempo_and_meter(self, client):
        source = b"""<score-partwise><part-list><score-part id="P1"><part-name>Flute</part-name>
          <midi-instrument id="I1"><midi-program>74</midi-program></midi-instrument>
          </score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions>
          <time><beats>3</beats><beat-type>4</beat-type></time></attributes>
          <direction><sound tempo="120"/></direction>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
          <direction><offset>-1</offset><sound tempo="60"/></direction>
          <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
          </measure></part></score-partwise>"""
        response = client.post(
            "/studio/api/projects/from-musicxml",
            data={"name": "Imported"},
            files={"file": ("score.musicxml", source, "application/xml")},
        )
        assert response.status_code == 200
        project = response.json()
        assert project["name"] == "Imported"
        assert project["audio_file"] is None
        assert project["tracks"][0]["name"] == "Flute"
        assert project["notes"][0]["start"] == 0
        assert project["notes"][0]["end"] == 1.5
        assert project["notes"][1]["start"] == 1.5
        assert project["notes"][1]["end"] == 3.5
        assert project["tempo_map"] == [{"beat": 0, "bpm": 120}, {"beat": 1, "bpm": 60}]
        assert project["time_signatures"] == [{"beat": 0, "beats": 3, "beat_type": 4}]

    def test_string_playability_uses_real_tuning_and_strict_interval_overlap(self, client):
        body = {
            "tracks": [{
                "id": "uke",
                "tuning": "ukulele",
                "capo": 0,
                "fret_count": 15,
            }],
            "notes": [
                {"id": "first", "track_id": "uke", "pitch": 60, "start": 0, "end": 1},
                {"id": "second", "track_id": "uke", "pitch": 60, "start": 1, "end": 2},
            ],
        }
        touching = client.post("/studio/api/analysis/string-playability", json=body)
        assert touching.status_code == 200
        assert touching.json() == {"unplayable_note_ids": [], "groups": []}

        body["notes"][1]["start"] = 0.5
        overlapping = client.post("/studio/api/analysis/string-playability", json=body)
        assert overlapping.status_code == 200
        assert overlapping.json() == {
            "unplayable_note_ids": ["first", "second"],
            "groups": [["first", "second"]],
        }
        invalid = client.post(
            "/studio/api/analysis/string-playability",
            json={
                "tracks": body["tracks"],
                "notes": [{
                    "id": "zero",
                    "track_id": "uke",
                    "pitch": 60,
                    "start": 1,
                    "end": 1,
                }],
            },
        )
        assert invalid.status_code == 422

    def test_string_playability_detects_unplayable_five_note_ukulele_chord(self, client):
        response = client.post("/studio/api/analysis/string-playability", json={
            "tracks": [{"id": "uke", "tuning": "ukulele_low_g", "capo": 0, "fret_count": 15}],
            "notes": [
                {"id": f"n{i}", "track_id": "uke", "pitch": pitch, "start": 0, "end": 1}
                for i, pitch in enumerate([55, 60, 64, 67, 72])
            ],
        })
        assert response.status_code == 200
        assert response.json()["unplayable_note_ids"] == ["n0", "n1", "n2", "n3", "n4"]

    def test_string_separation_returns_physically_playable_destination_groups(self, client):
        response = client.post("/studio/api/analysis/separate-strings", json={
            "tuning": "ukulele_low_g",
            "capo": 0,
            "fret_count": 15,
            "max_polyphony": 4,
            "notes": [
                {"id": f"n{i}", "track_id": "source", "pitch": pitch, "start": 0, "end": 1}
                for i, pitch in enumerate([55, 60, 64, 67, 72])
            ],
        })
        assert response.status_code == 200
        result = response.json()
        assert len(result["groups"]) == 2
        assert sorted(note for group in result["groups"] for note in group) == [f"n{i}" for i in range(5)]
        assert result["unplayable_note_ids"] == []

    def test_musicxml_import_rejects_bad_suffix_and_invalid_xml(self, client):
        wrong_type = client.post(
            "/studio/api/import/musicxml",
            files={"file": ("score.txt", b"<score-partwise/>", "application/xml")},
        )
        malformed = client.post(
            "/studio/api/import/musicxml",
            files={"file": ("score.xml", b"<score-partwise>", "application/xml")},
        )
        assert wrong_type.status_code == 400
        assert malformed.status_code == 400

    def test_returns_the_file_and_passes_the_choices_on(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen.update(midi=midi, quantized=quantized, key=key, chords=chords)
            Path(out).write_text("<score/>")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        r = client.post(
            "/studio/api/score/musicxml",
            json=body(key={"tonic": 3, "mode": "major"}, chords=False),
        )
        assert r.status_code == 200
        assert r.text == "<score/>"
        assert seen["midi"][:4] == b"MThd"
        assert seen["quantized"] is True
        assert seen["key"].label == "E♭ major"
        assert seen["chords"] is False

    def test_custom_track_name_fallback_and_ukulele_tab_reach_musicxml(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen.update(midi=midi, fretboard=fretboard)
            Path(out).write_text(
                "<score-partwise><part-list><score-part id='P1'>"
                "<part-name>Classical Guitar, acoustic guitar custom-uke</part-name>"
                "<score-instrument id='P1-I1'><instrument-name>Classical guitar</instrument-name>"
                "</score-instrument></score-part></part-list><part id='P1' /></score-partwise>"
            )

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        instrument = "acoustic_guitar#custom-uke"
        response = client.post(
            "/studio/api/score/musicxml",
            json={
                "notes": [{
                    **NOTES[0],
                    "instrument": instrument,
                    "track_name": "Concert Ukulele",
                    "midi_program": 24,
                }],
                "track_names": {instrument: "Concert Ukulele"},
                "fretboard": {"tuning": "ukulele", "tab": instrument, "fret_count": 24},
            },
        )

        assert response.status_code == 200
        assert ET.fromstring(response.content).findtext("part-list/score-part/part-name") == "Concert Ukulele"
        assert seen["fretboard"].tab_name == "Concert Ukulele"
        midi = mido.MidiFile(file=io.BytesIO(seen["midi"]))
        assert next(
            message.program
            for track in midi.tracks
            for message in track
            if message.type == "program_change"
        ) == 24

    def test_musicxml_export_embeds_versioned_native_track_metadata(self, client, monkeypatch):
        source = """<score-partwise><part-list><score-part id="P1"><part-name>Acoustic piano</part-name>
          <midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument>
          </score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
          </measure></part></score-partwise>"""

        def fake(midi, out, quantized, key, chords, fretboard=None):
            Path(out).write_text(source)

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        metadata = {
            "format": "muscriptor-track",
            "version": 1,
            "source": {"tempo_bpm": 120, "beat_grid": GRID, "meter": 4, "key": None},
            "tracks": [{"id": "track-stable", "name": "Piano Main", "instrument": "acoustic_piano", "volume": 82}],
            "notes": [{
                "id": "note-stable", "trackId": "track-stable", "instrument": "acoustic_piano",
                "pitch": 60, "start": 0.125, "end": 0.625, "velocity": 63,
            }],
            "customInstruments": [],
            "soundfonts": [],
        }
        response = client.post(
            "/studio/api/score/musicxml",
            json={
                **body(),
                "notes": [{
                    **NOTES[0], "instrument": "acoustic_piano", "track_name": "Piano Main",
                    "track_id": "track-stable",
                }],
                "muscriptor_metadata": metadata,
            },
        )
        assert response.status_code == 200
        imported = parse_musicxml(response.content)
        assert imported["parts"][0]["track_id"] == "track-stable"
        assert imported["muscriptor_metadata"]["notes"][0]["velocity"] == 63
        project = client.post(
            "/studio/api/projects/from-musicxml",
            data={"name": "Round trip"},
            files={"file": ("score.musicxml", response.content, "application/xml")},
        )
        assert project.status_code == 200
        assert project.json()["notes"] == metadata["notes"]
        assert project.json()["tracks"] == metadata["tracks"]
        midi = client.post(
            "/studio/api/export",
            json={"notes": project.json()["notes"], "beat_grid": project.json()["beat_grid"]},
        )
        assert midi.status_code == 200
        assert midi.content[:4] == b"MThd"

    def test_note_velocity_and_track_volume_reach_the_musicxml_midi(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen["midi"] = midi
            Path(out).write_text("<score/>")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        notes = [
            {
                "instrument": "violin",
                "pitch": 64,
                "start": 0,
                "end": 1,
                "velocity": 37,
                "volume": 49,
            }
        ]
        response = client.post(
            "/studio/api/score/musicxml",
            json={"notes": notes, "beat_grid": GRID},
        )

        assert response.status_code == 200
        midi = mido.MidiFile(file=io.BytesIO(seen["midi"]))
        messages = [message for track in midi.tracks for message in track]
        assert any(message.type == "note_on" and message.velocity == 37 for message in messages)
        assert any(
            message.type == "control_change" and message.control == 7 and message.value == 49
            for message in messages
        )

    def test_sustained_note_crosses_measure_boundaries_as_one_midi_note(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen["midi"] = midi
            Path(out).write_text("<score/>")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        notes = [{"instrument": "cello", "pitch": 48, "start": 0, "end": 5}]
        response = client.post(
            "/studio/api/score/musicxml",
            json={"notes": notes, "beat_grid": GRID},
        )

        assert response.status_code == 200
        midi = mido.MidiFile(file=io.BytesIO(seen["midi"]))
        track = next(
            track
            for track in midi.tracks
            if any(message.type == "note_on" and message.velocity > 0 for message in track)
        )
        tick = 0
        on = off = None
        for message in track:
            tick += message.time
            if message.type == "note_on" and message.note == 48 and message.velocity > 0:
                on = tick
            elif message.type == "note_off" and message.note == 48:
                off = tick
        assert on is not None and off is not None
        assert off - on > midi.ticks_per_beat * 4

    def test_without_a_grid_nothing_is_quantized(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen["quantized"] = quantized
            Path(out).write_text("<score/>")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        assert client.post("/studio/api/score/musicxml", json={"notes": NOTES}).status_code == 200
        assert seen["quantized"] is False

    def test_a_wrong_key_is_refused(self, client):
        r = client.post("/studio/api/score/musicxml", json=body(key={"tonic": 12, "mode": "major"}))
        assert r.status_code == 422

    def test_no_musescore_is_explained(self, client, monkeypatch):
        def fake(*args):
            raise MuseScoreNotFoundError("MuseScore was not found.")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        r = client.post("/studio/api/score/musicxml", json=body())
        assert r.status_code == 503
        assert "MuseScore" in r.json()["detail"]


class TestQuantizing:
    def starts(self, midi: bytes) -> list[int]:
        parsed = mido.MidiFile(file=io.BytesIO(midi))
        found = []
        for track in parsed.tracks:
            tick = 0
            for message in track:
                tick += message.time
                if message.type == "note_on" and message.velocity:
                    found.append(tick)
        return found

    def midi_for(self, client, monkeypatch, grid):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen["midi"] = midi
            Path(out).write_text("<score/>")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        notes = [{"instrument": "acoustic_piano", "pitch": 60, "start": 0.53, "end": 1.0}]
        request = {"notes": notes, "beat_grid": grid, "options": {"quantize": False, "bpm": None}}
        assert client.post("/studio/api/score/musicxml", json=request).status_code == 200
        return seen["midi"]

    def test_sheet_music_quantizes_even_if_the_panel_box_is_off(self, client, monkeypatch):
        midi = self.midi_for(client, monkeypatch, {**GRID, "beat_subdivision": 4})
        assert all(tick % 120 == 0 for tick in self.starts(midi))

    def test_with_no_measured_subdivision_it_uses_sixteenths(self, client, monkeypatch):
        midi = self.midi_for(client, monkeypatch, {**GRID, "beat_subdivision": None})
        assert all(tick % 120 == 0 for tick in self.starts(midi))


class TestPdf:
    def test_returns_a_zip_of_everything(self, client, monkeypatch):
        seen = {}

        def fake(midi, folder, quantized, key, chords, page, fretboard=None):
            seen["page"] = page
            paths = [folder / "score.mid", folder / "full_score.pdf"]
            for path in paths:
                path.write_bytes(b"x")
            return paths

        monkeypatch.setattr("studio.app.write_score", fake)
        r = client.post("/studio/api/score/pdf", json=body(page="a4"))
        assert r.status_code == 200
        assert seen["page"] == "a4"
        assert zipfile.ZipFile(io.BytesIO(r.content)).namelist() == ["score.mid", "full_score.pdf"]

    def test_the_fretboard_choice_reaches_the_writer(self, client, monkeypatch):
        seen = {}

        def fake(midi, folder, quantized, key, chords, page, fretboard=None):
            seen["fretboard"] = fretboard
            path = folder / "full_score.pdf"
            path.write_bytes(b"x")
            return [path]

        monkeypatch.setattr("studio.app.write_score", fake)
        choice = {"tuning": "drop_d", "capo": 0, "tab": "acoustic_guitar", "diagrams": False}
        assert client.post("/studio/api/score/pdf", json=body(fretboard=choice)).status_code == 200
        assert seen["fretboard"].tab == "acoustic_guitar" and seen["fretboard"].tuning == "drop_d"

    def test_an_unknown_page_is_refused(self, client):
        assert client.post("/studio/api/score/pdf", json=body(page="a3")).status_code == 422


class TestAudioRange:
    def project(self, client):
        return client.post("/studio/api/projects", files={"file": ("a.wav", wav_bytes())}).json()["id"]

    def test_cuts_the_range(self, client):
        pid = self.project(client)
        r = client.get(f"/studio/api/projects/{pid}/audio-range", params={"start": 0.02, "end": 0.07})
        assert r.status_code == 200
        data, rate = sf.read(io.BytesIO(r.content))
        assert rate == 16000
        assert len(data) == 800

    def test_refuses_a_backwards_range(self, client):
        pid = self.project(client)
        r = client.get(f"/studio/api/projects/{pid}/audio-range", params={"start": 2, "end": 1})
        assert r.status_code == 400

    def test_unknown_project(self, client):
        r = client.get(f"/studio/api/projects/{'0' * 32}/audio-range", params={"start": 0, "end": 1})
        assert r.status_code == 404


def measures_xml(count, beats=4):
    """A one-part MusicXML file of `count` empty measures."""
    bars = "".join(
        f'<measure number="{i + 1}">'
        + (f"<attributes><divisions>1</divisions><time><beats>{beats}</beats><beat-type>4</beat-type></time></attributes>" if i == 0 else "")
        + f"<note><rest/><duration>{beats}</duration></note></measure>"
        for i in range(count)
    )
    return f'<score-partwise><part-list/><part id="P1">{bars}</part></score-partwise>'


class TestView:
    def view(self, client, monkeypatch, json, count=3, beats=4):
        def fake(midi, out, quantized, key, chords, fretboard=None):
            Path(out).write_text(measures_xml(count, beats))
            return {"key": "C major", "chords": 2}

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        r = client.post("/studio/api/score/view", json=json)
        assert r.status_code == 200, r.text
        return r.json()

    def test_measures_follow_a_steady_grid(self, client, monkeypatch):
        got = self.view(client, monkeypatch, body())
        assert got["measures"] == [0, 2, 4]
        assert got["end"] == 6
        assert got["musicxml"].startswith("<score-partwise>")
        assert (got["key"], got["chords"]) == ("C major", 2)

    def test_a_chosen_meter_changes_the_measure_length(self, client, monkeypatch):
        got = self.view(client, monkeypatch, body(options={"beats_per_bar": 3}), beats=3)
        assert got["measures"] == [0, 1.5, 3]

    def test_times_are_transport_times(self, client, monkeypatch):
        # A note stored at 0.1 s, with an onset delay of 0.1 s, plays at 0 on the
        # transport. The recording starts 0.1 s before that downbeat, so a lead-in
        # bar comes first.
        grid = {**GRID, "onset_delay": 0.1}
        notes = [{**NOTES[0], "start": 0.1, "end": 1.1}]
        got = self.view(client, monkeypatch, {"notes": notes, "beat_grid": grid})
        assert got["measures"] == [-2, 0, 2]

    def test_music_before_the_first_downbeat_gets_a_bar_of_its_own(self, client, monkeypatch):
        grid = {**GRID, "first_downbeat": 0.5}
        got = self.view(client, monkeypatch, {"notes": NOTES, "beat_grid": grid})
        assert got["measures"][:2] == [-1.5, 0.5]

    def test_an_unsteady_grid_follows_its_beats(self, client, monkeypatch):
        beats = [0, 0.5, 1, 1.5, 2, 2.6, 3.2, 3.8, 4.4, 5.0, 5.6, 6.2, 6.8]
        grid = {**GRID, "steady": False, "beats": beats}
        got = self.view(client, monkeypatch, {"notes": NOTES, "beat_grid": grid})
        # Smoothing may put the first beat a hair after 0, which adds a lead-in bar.
        bars = [t for t in got["measures"] + [got["end"]] if t > -0.1][:3]
        assert bars == pytest.approx([0, 2.0, 4.4], abs=0.05)

    def test_leading_bars_are_never_trimmed(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen["midi"] = midi
            Path(out).write_text(measures_xml(3))

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        late = [{**NOTES[0], "start": 4.0, "end": 5.0}]
        body_ = {"notes": late, "beat_grid": GRID, "options": {"trim_leading_bars": True}}
        assert client.post("/studio/api/score/view", json=body_).status_code == 200
        midi = mido.MidiFile(file=io.BytesIO(seen["midi"]))
        first = min(
            sum(m.time for m in t[: i + 1])
            for t in midi.tracks
            for i, m in enumerate(t)
            if m.type == "note_on" and m.velocity
        )
        assert first == 8 * midi.ticks_per_beat

    def test_no_musescore_is_explained(self, client, monkeypatch):
        def fake(*args):
            raise MuseScoreNotFoundError("MuseScore was not found.")

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        r = client.post("/studio/api/score/view", json=body())
        assert r.status_code == 503
        assert "MuseScore" in r.json()["detail"]


class TestViewTiming:
    def view(self, client, monkeypatch, json):
        def fake(midi, out, quantized, key, chords, fretboard=None):
            Path(out).write_text(measures_xml(4))

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        r = client.post("/studio/api/score/view", json=json)
        assert r.status_code == 200, r.text
        return r.json()

    def test_measures_sit_on_the_tracked_beats_not_the_smoothed_ones(self, client, monkeypatch):
        # Late downbeats: smoothing pulls them about 0.1 s back towards the others.
        beats = [i * 0.5 + (0.12 if i % 4 == 0 and i > 0 else 0) for i in range(25)]
        grid = {**GRID, "steady": False, "beats": beats}
        got = self.view(client, monkeypatch, {"notes": NOTES, "beat_grid": grid})
        bars = [t for t in got["measures"] if t > -0.1][:3]
        assert bars == pytest.approx([0, 2.12, 4.12], abs=0.005)

    def test_a_rescaled_grid_uses_the_rescaled_beats(self, client, monkeypatch):
        # Twice the beats per tracked beat: four of them fill one second.
        beats = [i * 0.5 for i in range(25)]
        grid = {**GRID, "steady": False, "beats": beats}
        got = self.view(
            client, monkeypatch, {"notes": NOTES, "beat_grid": grid, "options": {"beat_scale": 2}}
        )
        bars = [t for t in got["measures"] if t > -0.1][:3]
        assert bars == pytest.approx([0, 1.0, 2.0], abs=0.01)

    def test_without_a_grid_measures_start_with_the_recording(self, client, monkeypatch):
        # No grid means no beats to measure a delay against, so nothing is shifted.
        notes = [{**NOTES[0], "start": 0.18 + 0.5 * i, "end": 0.6 + 0.5 * i} for i in range(8)]
        got = self.view(client, monkeypatch, {"notes": notes})
        assert got["measures"][:2] == [0, 2]


class TestViewTab:
    def test_the_choice_reaches_the_writer_and_the_report_comes_back(self, client, monkeypatch):
        seen = {}

        def fake(midi, out, quantized, key, chords, fretboard=None):
            seen["fretboard"] = fretboard
            Path(out).write_text(measures_xml(2, 4))
            return {"key": None, "chords": 0, "tab": {"moved": 3, "dropped": 1}}

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        choice = {"tuning": "ukulele", "capo": 2, "tab": "acoustic_guitar", "diagrams": False}
        r = client.post("/studio/api/score/view", json=body(fretboard=choice))
        assert r.status_code == 200
        assert r.json()["tab"] == {"moved": 3, "dropped": 1}
        assert seen["fretboard"].tuning == "ukulele" and seen["fretboard"].capo == 2

    def test_a_wrong_tuning_or_capo_is_refused(self, client):
        for choice in ({"tuning": "banjo"}, {"capo": 9}):
            r = client.post("/studio/api/score/view", json=body(fretboard=choice))
            assert r.status_code == 422

    def test_without_a_choice_there_is_no_tab(self, client, monkeypatch):
        def fake(midi, out, quantized, key, chords, fretboard=None):
            assert fretboard is None
            Path(out).write_text(measures_xml(2, 4))
            return {"key": None, "chords": 0}

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        assert client.post("/studio/api/score/view", json=body()).json()["tab"] is None


def sync_writer(count=2, beats=4):
    def fake(midi, out, quantized, key, chords, fretboard=None):
        Path(out).write_bytes(measures_xml(count, beats).encode("utf-8"))
        return {"key": None, "chords": 0}

    return fake


UNSTEADY = {**GRID, "steady": False, "beats": [i * 0.5 + (0.12 if i % 4 == 0 and i > 0 else 0) for i in range(40)]}
BEAT_NOTES = [{"instrument": "acoustic_piano", "pitch": 60, "start": i * 0.5, "end": i * 0.5 + 0.4} for i in range(24)]


class TestSync:
    def post(self, client, monkeypatch, count=2, beats=4, **extra):
        monkeypatch.setattr("studio.app.write_musicxml", sync_writer(count, beats))
        r = client.post("/studio/api/score/sync", json=body(**extra))
        assert r.status_code == 200
        return r.json()

    def test_returns_the_score_and_a_sync_document_that_hashes_it(self, client, monkeypatch):
        out = self.post(client, monkeypatch, sync={"score_filename": "song.musicxml", "audio_filename": "song.wav", "audio_duration": 183.42})
        sync = out["sync"]
        assert sync["format"] == "score-audio-sync" and sync["version"] == 1
        assert sync["score"] == {
            "filename": "song.musicxml",
            "sha256": hashlib.sha256(out["musicxml"].encode("utf-8")).hexdigest(),
        }
        assert sync["audio"] == {"filename": "song.wav", "durationSeconds": 183.42}
        assert sorted(sync) == ["anchors", "audio", "endQuarter", "endSeconds", "format", "score", "timingSource", "version"]

    def test_anchors_are_per_quarter_and_match_the_tempo(self, client, monkeypatch):
        sync = self.post(client, monkeypatch)["sync"]
        assert [a["quarter"] for a in sync["anchors"]] == [float(q) for q in range(8)]
        assert [a["seconds"] for a in sync["anchors"]] == pytest.approx([q * 0.5 for q in range(8)])
        assert sync["endQuarter"] == 8 and sync["endSeconds"] == pytest.approx(4.0)
        assert sync["timingSource"] == "tempo-map"

    def test_unknown_audio_is_left_out(self, client, monkeypatch):
        assert "audio" not in self.post(client, monkeypatch)["sync"]

    def test_the_lead_in_stays_negative(self, client, monkeypatch):
        grid = {**GRID, "onset_delay": 0.1}
        sync = self.post(client, monkeypatch, beat_grid=grid)["sync"]
        assert sync["anchors"][0] == {"quarter": 0.0, "seconds": pytest.approx(-2.0)}

    def test_timing_source_names_the_beats_it_used(self, client, monkeypatch):
        tracked = self.post(client, monkeypatch, beat_grid=UNSTEADY, notes=BEAT_NOTES)["sync"]
        assert tracked["timingSource"] == "tracked-beats"
        scaled = self.post(client, monkeypatch, beat_grid=UNSTEADY, notes=BEAT_NOTES, options={"beat_scale": 2})["sync"]
        assert scaled["timingSource"] == "smoothed-beats"
        fixed = self.post(client, monkeypatch, beat_grid=UNSTEADY, notes=BEAT_NOTES, options={"tempo_map": False})["sync"]
        assert fixed["timingSource"] == "tempo-map"

    def test_no_grid_is_well_formed_and_a_tempo_map(self, client, monkeypatch):
        monkeypatch.setattr("studio.app.write_musicxml", sync_writer())
        sync = client.post("/studio/api/score/sync", json={"notes": NOTES}).json()["sync"]
        assert sync["timingSource"] == "tempo-map" and sync["anchors"][0]["quarter"] == 0.0

    def test_a_trimmed_score_counts_from_what_it_kept(self, client, monkeypatch):
        late = [{"instrument": "acoustic_piano", "pitch": 60, "start": 8.0, "end": 9.0}]
        whole = self.post(client, monkeypatch, notes=late)["sync"]
        trimmed = self.post(client, monkeypatch, notes=late, options={"trim_leading_bars": True})["sync"]
        assert whole["anchors"][0]["seconds"] == pytest.approx(0.0)
        assert trimmed["anchors"][0]["seconds"] == pytest.approx(8.0)
        assert trimmed["anchors"][4]["seconds"] == pytest.approx(10.0)

    def test_the_pdf_zip_carries_sync_data_for_its_musicxml(self, client, monkeypatch):
        def fake(midi, folder, quantized, key, chords, page, fretboard=None):
            xml = folder / "score.musicxml"
            xml.write_bytes(measures_xml(2, 4).encode("utf-8"))
            return [xml]

        monkeypatch.setattr("studio.app.write_score", fake)
        r = client.post("/studio/api/score/pdf", json=body())
        archive = zipfile.ZipFile(io.BytesIO(r.content))
        assert archive.namelist() == ["score.musicxml", "score.sync.json"]
        sync = json.loads(archive.read("score.sync.json"))
        assert sync["score"]["filename"] == "score.musicxml"
        assert sync["score"]["sha256"] == hashlib.sha256(archive.read("score.musicxml")).hexdigest()

    def test_the_hash_is_of_the_bytes_written(self, client, monkeypatch):
        written = "<?xml version='1.0'?>\r\n<!-- Kočky -->\r\n".encode("utf-8") + measures_xml(2, 4).encode("utf-8")

        def fake(midi, out, quantized, key, chords, fretboard=None):
            Path(out).write_bytes(written)
            return {"key": None, "chords": 0}

        monkeypatch.setattr("studio.app.write_musicxml", fake)
        out = client.post("/studio/api/score/sync", json=body()).json()
        assert out["sync"]["score"]["sha256"] == hashlib.sha256(written).hexdigest()
        assert out["musicxml"].encode("utf-8") == written

