import { describe, expect, it } from "vitest";
import type { ImportedMusicXmlPart, ProjectDoc } from "../api";
import { musicXmlBeatGrid, prepareMusicXmlImport } from "./musicXmlImport";

const parts: ImportedMusicXmlPart[] = [
  {
    id: "P1",
    name: "Violin",
    program: 40,
    drums: false,
    end: 2,
    notes: [
      { pitch: 60, start: 1, end: 2 },
      { pitch: 64, start: 2, end: 2.5 },
    ],
  },
  {
    id: "P2",
    name: "Violin",
    program: 40,
    drums: false,
    end: 1,
    notes: [{ pitch: 55, start: 0, end: 1 }],
  },
];

const destinationGrid: ProjectDoc["beat_grid"] = {
  bpm: 120,
  beats_per_bar: 4,
  first_downbeat: 0,
  onset_delay: 0,
  steady: true,
  beats: null,
};

const baseSettings = {
  placement: "original" as const,
  alignment: "tempo" as const,
  measure: 1,
  cursorSeconds: 0,
  destinationEndSeconds: 0,
  destinationGrid,
  destinationMeter: 4,
  transpose: 0,
  sourceTempoMap: [],
  sourceBeatsPerBar: 4,
  sourceKey: null,
  sourceTimeSignatures: [],
  sourceKeySignatures: [],
  partSettings: {},
};

describe("MusicXML import preparation", () => {
  it("builds a beat grid that retains source tempo changes", () => {
    const grid = musicXmlBeatGrid([{ beat: 0, bpm: 120 }, { beat: 2, bpm: 60 }], 3, 4);
    expect(grid.bpm).toBe(120);
    expect(grid.beats_per_bar).toBe(3);
    expect(grid.beats).toEqual([0, 0.5, 1, 2, 3]);
    expect(grid.steady).toBe(false);
  });

  it("creates independent same-instrument tracks with unique notes", () => {
    const result = prepareMusicXmlImport(parts, baseSettings);
    expect(result.tracks).toHaveLength(2);
    expect(result.tracks[0].instrument).toContain("program_40#");
    expect(result.tracks[0].instrument).not.toBe(result.tracks[1].instrument);
    expect(new Set(result.notes.map((note) => note.id)).size).toBe(3);
    expect(result.notes.map((note) => note.trackId)).toEqual([
      result.tracks[0].id,
      result.tracks[0].id,
      result.tracks[1].id,
    ]);
  });

  it("places musical beats on the destination tempo grid and transposes", () => {
    const result = prepareMusicXmlImport(parts.slice(0, 1), {
      ...baseSettings,
      placement: "measure",
      measure: 3,
      transpose: 12,
    });
    expect(result.notes[0]).toMatchObject({ pitch: 72, start: 4.5, end: 5 });
  });

  it("preserves source elapsed timing while aligning its first note to the cursor", () => {
    const result = prepareMusicXmlImport(parts.slice(0, 1), {
      ...baseSettings,
      placement: "cursor",
      alignment: "elapsed",
      cursorSeconds: 5,
      sourceTempoMap: [{ beat: 0, bpm: 120 }, { beat: 2, bpm: 60 }],
    });
    expect(result.notes[0]).toMatchObject({ start: 5, end: 5.5 });
    expect(result.notes[1]).toMatchObject({ start: 5.5, end: 6 });
  });

  it("rejects transpositions outside the MIDI pitch range", () => {
    expect(() => prepareMusicXmlImport(parts, {
      ...baseSettings,
      transpose: -60,
    })).toThrow(/MIDI pitch range/);
  });
});
