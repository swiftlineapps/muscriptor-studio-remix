import { describe, expect, it } from "vitest";
import type { ProjectDoc, ProjectNote, ProjectTrack } from "../api";
import {
  extractedTrack,
  extractNotesToTrack,
  moveNotesToTrack,
  copyNotesToTrack,
  separateTrackPatch,
} from "./trackOperations";
import { NoteStore } from "./noteStore";
import { normalizeProject, trackIdOf } from "./tracks";

const note = (id: string, instrument: string, trackId?: string): ProjectNote => ({
  id,
  instrument,
  ...(trackId ? { trackId } : {}),
  pitch: 60,
  start: 1.25,
  end: 2.5,
  velocity: 83,
});

function project(notes: ProjectNote[], partial: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    id: "project",
    name: "Song",
    status: "completed",
    model: null,
    notes,
    beat_grid: null,
    audio_name: "song.wav",
    created: 0,
    updated: 0,
    opened: 0,
    ...partial,
  };
}

describe("track migration", () => {
  it("assigns stable track ids and migrates legacy volume values", () => {
    const old = project(
      [note("a", "acoustic_guitar"), note("b", "acoustic_guitar#2"), note("c", "drums")],
      { trackVolumes: { acoustic_guitar: 62, "acoustic_guitar#2": 18 } },
    );

    const migrated = normalizeProject(old);

    expect(migrated.notes.map((item) => item.trackId)).toEqual([
      "legacy:acoustic_guitar",
      "legacy:acoustic_guitar#2",
      "legacy:drums",
    ]);
    expect(migrated.tracks?.map(({ instrument, volume }) => [instrument, volume])).toEqual([
      ["acoustic_guitar", 62],
      ["acoustic_guitar#2", 18],
      ["drums", 127],
    ]);
    expect(migrated.tracks?.find((track) => track.instrument === "acoustic_guitar")?.rangeLow).toBe(40);
    expect(migrated.tracks?.find((track) => track.instrument === "drums")?.rangeLow).toBeNull();
    expect(old.notes.every((item) => item.trackId === undefined)).toBe(true);
  });

  it("keeps explicitly identified tracks independent even with the same instrument", () => {
    const tracks: ProjectTrack[] = [
      { id: "one", name: "Violin A", instrument: "violin", volume: 72 },
      { id: "two", name: "Violin B", instrument: "violin", volume: 41 },
    ];
    const migrated = normalizeProject(project([note("a", "violin", "one"), note("b", "violin", "two")], { tracks }));

    expect(migrated.notes.map((item) => item.trackId)).toEqual(["one", "two"]);
    expect(migrated.tracks?.map((track) => track.volume)).toEqual([72, 41]);
  });

  it("uses the instrument as the implicit identity for pre-migration notes", () => {
    expect(trackIdOf(note("a", "cello"))).toBe("cello");
  });

  it("keeps playback-only definitions separate and fills the built-in ukulele default", () => {
    const migrated = normalizeProject(project(
      [note("a", "acoustic_guitar#custom-uke", "uke-track")],
      {
        tracks: [{
          id: "uke-track",
          name: "Concert Ukulele",
          instrument: "acoustic_guitar#custom-uke",
          customInstrumentId: "builtin-ukulele",
          volume: 74,
        }],
      },
    ));

    expect(migrated.customInstruments?.[0]).toMatchObject({
      id: "builtin-ukulele",
      name: "Ukulele",
      gmFallbackProgram: 24,
      tuning: "ukulele",
      fretCount: 15,
    });
    expect(migrated.tracks?.[0]).toMatchObject({
      id: "uke-track",
      customInstrumentId: "builtin-ukulele",
      rangeLow: 60,
      rangeHigh: 84,
    });
  });
});

describe("track operations", () => {
  const source: ProjectTrack = { id: "a", name: "Guitar", instrument: "acoustic_guitar", volume: 65 };
  const target: ProjectTrack = { id: "b", name: "Bass", instrument: "electric_bass", volume: 47 };

  it("creates a distinct extracted track with inherited sound and volume", () => {
    expect(extractedTrack(source, [source], () => "new")).toEqual({
      id: "new",
      name: "Acoustic guitar 2",
      instrument: "acoustic_guitar#2",
      volume: 65,
    });
  });

  it("moves only selected notes and preserves their musical data", () => {
    const a = note("a", source.instrument, source.id);
    const b = note("b", source.instrument, source.id);
    const moved = moveNotesToTrack([a, b], new Set(["b"]), target);

    expect(moved.update).toEqual([
      { before: b, after: { ...b, instrument: target.instrument, trackId: target.id } },
    ]);
  });

  it("extracts notes and the new track in one patch", () => {
    const a = note("a", source.instrument, source.id);
    const patch = extractNotesToTrack([a], new Set([a.id]), source, target);
    expect(patch.addTrack).toEqual([target]);
    expect(patch.update?.[0].after).toMatchObject({
      id: a.id,
      pitch: a.pitch,
      start: a.start,
      end: a.end,
      velocity: a.velocity,
      trackId: target.id,
      instrument: target.instrument,
    });
  });

  it("copies notes with new ids while retaining timing and velocity", () => {
    const a = note("a", source.instrument, source.id);
    const patch = copyNotesToTrack([a], new Set([a.id]), target, () => "copy");
    expect(patch.add).toEqual([
      { ...a, id: "copy", instrument: target.instrument, trackId: target.id },
    ]);
  });

  it("separates notes into same-instrument tracks with one undoable muted backup", () => {
    const a = note("a", source.instrument, source.id);
    const b = { ...note("b", source.instrument, source.id), pitch: 67, start: 2, end: 3 };
    const ids = ["voice-2", "backup", "copy-a", "copy-b"];
    const patch = separateTrackPatch(
      [a, b],
      [source],
      source,
      [[a], [b]],
      source,
      "Guitar voice",
      true,
      () => ids.shift()!,
    );
    const store = new NoteStore([a, b], [source]);
    store.apply(patch);
    expect(store.notes.filter((item) => item.id === "a" || item.id === "b").map((item) => item.trackId))
      .toEqual([source.id, "voice-2"]);
    expect(store.tracks.map((item) => [item.name, item.muted])).toEqual([
      ["Guitar voice", undefined],
      ["Guitar voice 2", undefined],
      ["Guitar backup", true],
    ]);
    expect(store.notes).toHaveLength(4);
    store.undo();
    expect(store.notes).toEqual([a, b]);
    expect(store.tracks).toEqual([source]);
    store.redo();
    expect(store.notes).toHaveLength(4);
    expect(store.tracks.find((item) => item.id === "backup")?.muted).toBe(true);
  });
});
