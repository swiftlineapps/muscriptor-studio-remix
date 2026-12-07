import io
import xml.etree.ElementTree as ET

import mido
import pytest
from fastapi.testclient import TestClient

from muscriptor.server import ExportNote
from studio.analysis import _weight
from studio.app import create_studio_app
from studio.models import SwitchableModel, make_exporter
from studio.tab import find_part
from studio.tracks import base_instrument, track_title, write_midi


def note(instrument, pitch=60, start=0.0, volume=127, velocity=100):
    return {
        "instrument": instrument,
        "pitch": pitch,
        "start": start,
        "end": start + 1.0,
        "volume": volume,
        "velocity": velocity,
    }


@pytest.fixture(scope="module")
def exporter():
    return make_exporter()


@pytest.fixture
def client(tmp_path, exporter):
    holder = SwitchableModel(
        loader=lambda s, d: None, free=lambda: None, exporter=exporter, weights={}
    )
    return TestClient(create_studio_app(holder, data_dir=tmp_path, tagger=None))


def note_tracks(midi: bytes):
    """Each track with notes: its name, program and channel, and how many notes."""
    found = {}
    for track in mido.MidiFile(file=io.BytesIO(midi)).tracks:
        ons = [m for m in track if m.type == "note_on" and m.velocity > 0]
        if not ons:
            continue
        name = next(m.name for m in track if m.type == "track_name")
        program = next((m.program for m in track if m.type == "program_change"), None)
        found[name] = {"program": program, "channel": ons[0].channel, "notes": len(ons)}
    return found


def test_names():
    assert base_instrument("acoustic_guitar#2") == "acoustic_guitar"
    assert base_instrument("acoustic_guitar") == "acoustic_guitar"
    assert track_title("acoustic_guitar#2") == "acoustic guitar 2"
    assert track_title("acoustic_guitar") == "acoustic guitar"


def test_a_split_track_exports_as_its_own_track_of_the_same_instrument(client):
    notes = [
        note("acoustic_guitar", 50),
        note("acoustic_guitar", 52, 1.0),
        note("acoustic_guitar#2", 76),
        note("drums", 36),
    ]
    r = client.post("/studio/api/export", json={"notes": notes})
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/midi"
    tracks = note_tracks(r.content)
    assert set(tracks) == {"acoustic guitar", "acoustic guitar 2", "drums"}
    first, second = tracks["acoustic guitar"], tracks["acoustic guitar 2"]
    assert first["program"] == second["program"] == 24
    assert first["channel"] != second["channel"]
    assert (first["notes"], second["notes"]) == (2, 1)


def test_two_split_tracks_stay_apart_and_no_real_program_is_taken(client):
    notes = [
        note("acoustic_piano", 60),
        note("violin", 62),
        note("violin#2", 74),
        note("violin#3", 86),
    ]
    tracks = note_tracks(client.post("/studio/api/export", json={"notes": notes}).content)
    assert set(tracks) == {"acoustic piano", "violin", "violin 2", "violin 3"}
    assert tracks["acoustic piano"]["program"] == 0
    assert tracks["violin 2"]["program"] == tracks["violin"]["program"]
    assert tracks["violin 3"]["program"] == tracks["violin"]["program"]


def test_a_program_already_in_use_is_not_taken_for_a_split_track(exporter):
    notes = [
        ExportNote(instrument=name, pitch=60, start=0.0, end=1.0)
        for name in ("program_0", "program_1", "violin", "violin#2")
    ]
    tracks = note_tracks(write_midi(exporter.events_to_midi_bytes, notes))
    assert tracks["program 0"]["program"] == 0
    assert tracks["program 1"]["program"] == 1
    assert tracks["violin 2"]["program"] == tracks["violin"]["program"] == 40


def test_only_the_split_track_can_be_exported(client):
    tracks = note_tracks(
        client.post("/studio/api/export", json={"notes": [note("acoustic_guitar#2")]}).content
    )
    assert tracks["acoustic guitar 2"]["program"] == 24


def test_custom_playback_tracks_keep_their_name_and_gm_fallback_program(client):
    response = client.post(
        "/studio/api/export",
        json={
            "notes": [
                {
                    **note("acoustic_guitar#custom-ukulele"),
                    "track_name": "Concert Ukulele",
                    "midi_program": 24,
                },
                {
                    **note("acoustic_guitar#custom-keys", pitch=72),
                    "track_name": "Custom Keys",
                    "midi_program": 0,
                },
            ]
        },
    )
    assert response.status_code == 200
    tracks = note_tracks(response.content)
    assert tracks["Concert Ukulele"]["program"] == 24
    assert tracks["Custom Keys"]["program"] == 0


def test_imported_program_tracks_keep_unique_names_and_programs(client):
    response = client.post(
        "/studio/api/export",
        json={
            "notes": [{
                **note("program_73#import-abc123"),
                "track_name": "Imported Flute",
                "midi_program": 73,
            }]
        },
    )
    assert response.status_code == 200
    track = note_tracks(response.content)["Imported Flute"]
    assert track["program"] == 73


def test_custom_fallback_program_is_bounded(client):
    response = client.post(
        "/studio/api/export",
        json={
            "notes": [{
                **note("acoustic_guitar#custom-ukulele"),
                "track_name": "Ukulele",
                "midi_program": 128,
            }]
        },
    )
    assert response.status_code == 422


def test_a_song_with_no_split_track_is_the_same_as_upstreams_export(client):
    body = {"notes": [note("acoustic_guitar", 50), note("drums", 36)]}
    ours = client.post("/studio/api/export", json=body).content
    assert ours == client.post("/export", json=body).content


def test_track_volumes_export_as_independent_cc7_without_changing_note_velocity(client):
    notes = [
        note("acoustic_guitar", pitch=50, volume=38),
        note("acoustic_guitar#2", pitch=76, volume=91),
    ]
    response = client.post("/studio/api/export", json={"notes": notes})
    assert response.status_code == 200
    midi = mido.MidiFile(file=io.BytesIO(response.content))
    by_name = {}
    for track in midi.tracks:
        name = next((message.name for message in track if message.type == "track_name"), None)
        if name not in ("acoustic guitar", "acoustic guitar 2"):
            continue
        volume = next(
            message.value
            for message in track
            if message.type == "control_change" and message.control == 7
        )
        note_on = next(message for message in track if message.type == "note_on" and message.velocity > 0)
        by_name[name] = (volume, note_on.velocity)
    assert by_name["acoustic guitar"][0] == 38
    assert by_name["acoustic guitar 2"][0] == 91

    default = client.post(
        "/studio/api/export",
        json={"notes": [{**item, "volume": 127} for item in notes]},
    )
    default_midi = mido.MidiFile(file=io.BytesIO(default.content))
    default_velocities = [
        message.velocity
        for track in default_midi.tracks
        for message in track
        if message.type == "note_on" and message.velocity > 0
    ]
    assert sorted(velocity for _, velocity in by_name.values()) == sorted(default_velocities)


def test_note_velocities_are_independent_within_same_instrument_track(client):
    notes = [
        note("acoustic_guitar", pitch=60, start=0, velocity=35),
        note("acoustic_guitar", pitch=60, start=2, velocity=89),
        note("acoustic_guitar#2", pitch=60, start=1, velocity=57),
    ]
    response = client.post("/studio/api/export", json={"notes": notes})
    assert response.status_code == 200
    midi = mido.MidiFile(file=io.BytesIO(response.content))
    velocities = {}
    for track in midi.tracks:
        name = next((message.name for message in track if message.type == "track_name"), None)
        if name in ("acoustic guitar", "acoustic guitar 2"):
            velocities[name] = [
                message.velocity
                for message in track
                if message.type == "note_on" and message.velocity > 0
            ]
    assert velocities == {"acoustic guitar": [35, 89], "acoustic guitar 2": [57]}


@pytest.mark.parametrize("velocity", [0, 128])
def test_invalid_note_velocities_are_rejected(client, velocity):
    response = client.post("/studio/api/export", json={"notes": [note("violin", velocity=velocity)]})
    assert response.status_code == 422


def test_options_reach_the_export(client):
    grid = {"bpm": 120, "beats_per_bar": 3, "first_downbeat": 0, "onset_delay": 0.0, "steady": True}
    body = {"notes": [note("violin#2")], "beat_grid": grid}
    midi = mido.MidiFile(file=io.BytesIO(client.post("/studio/api/export", json=body).content))
    meter = next(m for track in midi.tracks for m in track if m.type == "time_signature")
    assert meter.numerator == 3


def test_unknown_instruments_are_refused(client):
    r = client.post("/studio/api/export", json={"notes": [note("banana#2")]})
    assert r.status_code == 400
    assert "banana" in r.json()["detail"]


def test_a_split_bass_still_counts_as_bass():
    class Note:
        def __init__(self, instrument):
            self.instrument = instrument
            self.pitch = 60

    assert _weight(Note("electric_bass#2")) == _weight(Note("electric_bass"))
    assert _weight(Note("electric_bass#2")) > _weight(Note("violin"))


def test_tab_finds_the_split_track():
    root = ET.fromstring(
        "<score-partwise><part-list>"
        '<score-part id="P1"><part-name>Contra Guitar, acoustic guitar</part-name></score-part>'
        '<score-part id="P2"><part-name>Contra Guitar, acoustic guitar 2</part-name></score-part>'
        '</part-list><part id="P1"/><part id="P2"/></score-partwise>'
    )
    assert find_part(root, "acoustic_guitar#2").get("id") == "P2"
    assert find_part(root, "acoustic_guitar").get("id") == "P1"
