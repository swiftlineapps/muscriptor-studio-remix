import { describe, expect, it } from "vitest";
import { BasicMIDI, MIDIControllers, MIDIMessage } from "spessasynth_core";
import {
  customTrackInstrument,
  playbackPreset,
  UKULELE,
  withBuiltinInstruments,
} from "./customInstruments";
import { routeOfflinePresets } from "./renderAudio";

function midiWithNamedProgram(trackName: string) {
  const name = new TextEncoder().encode(trackName);
  const events = new Uint8Array([
    0, 0xff, 3, name.length, ...name,
    0, 0xc0, 24,
    0, 0x90, 60, 100,
    96, 0x80, 60, 0,
    0, 0xff, 0x2f, 0,
  ]);
  const bytes = new Uint8Array(22 + events.length);
  bytes.set([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 0, 96]);
  bytes.set([0x4d, 0x54, 0x72, 0x6b], 14);
  new DataView(bytes.buffer).setUint32(18, events.length);
  bytes.set(events, 22);
  return BasicMIDI.fromArrayBuffer(bytes.buffer);
}

describe("playback-only instrument definitions", () => {
  it("provides the built-in ukulele without adding it to AI instruments", () => {
    expect(withBuiltinInstruments()).toEqual([UKULELE]);
    expect(UKULELE).toMatchObject({
      name: "Ukulele",
      clef: "treble",
      tuning: "ukulele",
      alternativeTunings: ["ukulele_low_g"],
      gmFallbackProgram: 24,
      fretCount: 15,
      rangeLow: 60,
      rangeHigh: 84,
    });
    expect(customTrackInstrument("test-id")).toBe("acoustic_guitar#custom-test-id");
  });

  it("selects the imported bank/program and falls back when its local file is absent", () => {
    const custom = {
      ...UKULELE,
      soundfontId: "sf",
      bankMSB: 2,
      bankLSB: 3,
      program: 81,
      gmFallbackProgram: 24,
      bankOffset: 4,
    };
    expect(playbackPreset(custom, true)).toEqual({
      bankMSB: 6,
      bankLSB: 3,
      program: 81,
      custom: true,
    });
    expect(playbackPreset(custom, false)).toEqual({
      bankMSB: 0,
      bankLSB: 0,
      program: 24,
      custom: false,
    });
  });

  it("routes an offline MIDI track to the selected SF2 preset by its persisted name", () => {
    const midi = midiWithNamedProgram("Concert Ukulele");
    routeOfflinePresets(
      midi,
      [{
        trackName: "Concert Ukulele",
        soundfontId: "sf",
        bankMSB: 2,
        bankLSB: 5,
        program: 77,
        bankOffset: 3,
      }],
      new Set(["sf"]),
    );
    const track = midi.tracks[0];
    expect(track.events.some((event) =>
      event.statusByte === 0xb0 &&
      event.data[0] === MIDIControllers.bankSelect && event.data[1] === 5,
    )).toBe(true);
    expect(track.events.some((event) =>
      event.statusByte === 0xb0 &&
      event.data[0] === MIDIControllers.bankSelectLSB && event.data[1] === 5,
    )).toBe(true);
    expect(track.events.some((event) =>
      event.statusByte === MIDIMessage.programChange(0, 0, 77).statusByte &&
      event.data[0] === 77,
    )).toBe(true);
  });

  it("leaves a track on its exported GM fallback when its SoundFont is missing", () => {
    const midi = midiWithNamedProgram("Concert Ukulele");
    routeOfflinePresets(
      midi,
      [{
        trackName: "Concert Ukulele",
        soundfontId: "missing",
        bankMSB: 2,
        bankLSB: 5,
        program: 77,
        bankOffset: 3,
      }],
      new Set(),
    );
    expect(midi.tracks[0].events.some((event) =>
      event.statusByte === MIDIMessage.programChange(0, 0, 24).statusByte &&
      event.data[0] === 24,
    )).toBe(true);
    expect(midi.tracks[0].events.some((event) =>
      event.statusByte === MIDIMessage.programChange(0, 0, 77).statusByte &&
      event.data[0] === 77,
    )).toBe(false);
  });
});
