import { describe, expect, it } from "vitest";
import type { ProjectDoc, ProjectNote, ProjectTrack } from "../api";
import { NoteStore } from "./noteStore";
import { createTrackFile, parseTrackFile, prepareTrackImport } from "./trackFile";

const grid = (bpm: number) => ({
  bpm,
  beats_per_bar: 4,
  first_downbeat: 0,
  onset_delay: 0,
  beats: null,
});

const track: ProjectTrack = {
  id: "track-source",
  name: "Violin part",
  instrument: "violin",
  volume: 74,
  rangeLow: 55,
  rangeHigh: 100,
};

const note: ProjectNote = {
  id: "note-source",
  trackId: track.id,
  instrument: track.instrument,
  pitch: 65,
  start: 0.5,
  end: 1.25,
  velocity: 37,
};

const project = {
  id: "source",
  name: "Source",
  status: "completed",
  model: null,
  notes: [note],
  tracks: [track],
  beat_grid: grid(120),
  meter: 4,
  key: { tonic: 5, mode: "major" },
  audio_name: "source.wav",
  audio_file: "audio.wav",
  created: 0,
  updated: 0,
  opened: 0,
} as ProjectDoc;

const options = (overrides = {}) => ({
  placement: "original" as const,
  alignment: "tempo" as const,
  measure: 1,
  cursorSeconds: 0,
  transpose: 0,
  destinationGrid: grid(120),
  destinationMeter: 4,
  destinationEndSeconds: 0,
  existingCustomInstruments: [],
  existingSoundfonts: [],
  ...overrides,
});

describe("native track files", () => {
  it("round-trips exact notes and track metadata in the versioned schema", () => {
    const portableTrack = { ...track, maxPolyphony: 4, muted: true };
    const source = { ...project, tracks: [portableTrack] };
    const file = parseTrackFile(JSON.parse(JSON.stringify(createTrackFile(source, new Set([track.id])))));
    expect(file.format).toBe("muscriptor-track");
    expect(file.version).toBe(1);
    expect(file.source.tempo_bpm).toBe(120);
    expect(file.tracks).toEqual([portableTrack]);
    expect(file.notes).toEqual([note]);
    expect(file.source.key).toEqual(project.key);
    expect(file).not.toHaveProperty("audio_file");
    expect(file).not.toHaveProperty("audio_name");
    expect(file).not.toHaveProperty("model");
  });

  it("exports only chosen notes without dropping their track definition", () => {
    const second = { ...note, id: "other", start: 2, end: 3 };
    const source = { ...project, notes: [note, second] };
    const file = createTrackFile(source, new Set([track.id]), new Set([second.id]));
    expect(file.tracks).toEqual([track]);
    expect(file.notes).toEqual([second]);
  });

  it("preserves elapsed placement while creating unique destination identities", () => {
    const file = parseTrackFile(createTrackFile(project, new Set([track.id])));
    const moved = prepareTrackImport(file, options({
      placement: "cursor",
      alignment: "elapsed",
      cursorSeconds: 10,
      transpose: 12,
    }), [track]);
    expect(moved.tracks[0]).toMatchObject({
      name: "Violin part (import 2)",
      volume: 74,
      rangeLow: 55,
    });

    expect(moved.tracks[0].instrument).toMatch(/^violin#import-/);
    expect(moved.tracks[0].id).not.toBe(track.id);
    expect(moved.notes[0]).toMatchObject({
      trackId: moved.tracks[0].id,
      instrument: moved.tracks[0].instrument,
      pitch: 77,
      start: 10,
      end: 10.75,
      velocity: 37,
    });
    expect(moved.notes[0].id).not.toBe(note.id);
  });

  it("applies imported notes, tracks and metadata as one undoable patch", () => {
    const file = parseTrackFile(createTrackFile(project, new Set([track.id])));
    const imported = prepareTrackImport(file, options(), []);
    const store = new NoteStore();
    let metadataPresent = false;
    store.apply({
      add: imported.notes,
      addTrack: imported.tracks,
      effect: {
        redo: () => { metadataPresent = true; },
        undo: () => { metadataPresent = false; },
      },
    });
    metadataPresent = true;
    expect(store.notes).toHaveLength(1);
    expect(store.tracks).toHaveLength(1);
    store.undo();
    expect(store.notes).toHaveLength(0);
    expect(store.tracks).toHaveLength(0);
    expect(metadataPresent).toBe(false);
    store.redo();
    expect(store.notes).toHaveLength(1);
    expect(store.tracks).toHaveLength(1);
    expect(metadataPresent).toBe(true);
  });

  it("aligns imported measure placement to destination tempo", () => {
    const file = parseTrackFile(createTrackFile(project, new Set([track.id])));
    const moved = prepareTrackImport(file, options({
      placement: "measure",
      measure: 2,
      destinationGrid: grid(60),
    }), []);
    expect(moved.notes[0].start).toBe(4);
    expect(moved.notes[0].end).toBe(5.5);
  });

  it("preserves musical position across different tracked beat grids", () => {
    const sourceGrid = {
      ...grid(120),
      first_downbeat: 1.1,
      onset_delay: 0.1,
      beats: [0.2, 0.7, 1.1, 1.6, 2.2],
    };
    const targetGrid = {
      ...grid(100),
      first_downbeat: 0.6,
      onset_delay: 0.05,
      beats: [0.1, 0.6, 1.2, 1.8, 2.4],
    };
    const source = {
      ...project,
      beat_grid: sourceGrid,
      notes: [{ ...note, start: 1.2, end: 1.7 }],
    } as ProjectDoc;
    const file = parseTrackFile(createTrackFile(source, new Set([track.id])));
    const moved = prepareTrackImport(file, options({
      placement: "original",
      destinationGrid: targetGrid,
    }), []);
    expect(moved.notes[0].start).toBeCloseTo(0.65);
    expect(moved.notes[0].end).toBeCloseTo(1.25);
  });

  it("keeps custom preset and SoundFont references while splitting same-instrument tracks", () => {
    const secondTrack = { ...track, id: "track-source-2", name: "Violin part 2" };
    const secondNote = { ...note, id: "note-source-2", trackId: secondTrack.id };
    const custom = {
      id: "custom-preset",
      name: "Local flute",
      soundfontId: "font-ref",
      bankMSB: 0,
      bankLSB: 0,
      program: 8,
      gmFallbackProgram: 73,
      clef: "treble" as const,
      tuning: null,
      alternativeTunings: [],
      fretCount: null,
      rangeLow: 48,
      rangeHigh: 96,
    };
    const source = {
      ...project,
      tracks: [
        { ...track, customInstrumentId: custom.id },
        { ...secondTrack, customInstrumentId: custom.id },
      ],
      notes: [note, secondNote],
      customInstruments: [custom],
      soundfonts: [{ id: "font-ref", name: "local.sf2", bankOffset: 0 }],
    } as ProjectDoc;
    const file = parseTrackFile(createTrackFile(source, new Set([track.id, secondTrack.id])));
    const moved = prepareTrackImport(file, options(), []);
    expect(moved.tracks[0].instrument).not.toBe(moved.tracks[1].instrument);
    expect(moved.tracks.map((item) => item.customInstrumentId)).toEqual([custom.id, custom.id]);
    expect(moved.customInstruments[0].soundfontId).toBe("font-ref");
    expect(moved.soundfonts[0].id).toBe("font-ref");
  });

  it("rejects unsupported versions, malformed data, and out-of-range transpose", () => {
    expect(() => parseTrackFile({ format: "muscriptor-track", version: 9 })).toThrow(/supported/);
    const file = parseTrackFile(createTrackFile(project, new Set([track.id])));
    expect(() => prepareTrackImport(file, options({ transpose: 80 }), [])).toThrow(/pitch range/);
  });
});
