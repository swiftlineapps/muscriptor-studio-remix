import { describe, expect, it } from "vitest";
import type { ProjectNote, ProjectTrack } from "../api";
import {
  foldPitchIntoRange,
  noteIsOutOfRange,
  notesOutOfRange,
  previewRangeCorrections,
  rangeCorrectionPatch,
  trackPitchRange,
} from "./instrumentRanges";

const violin: ProjectTrack = {
  id: "violin",
  name: "Violin",
  instrument: "violin#2",
  volume: 127,
};

const note = (id: string, pitch: number, instrument = "violin#2"): ProjectNote => ({
  id,
  instrument,
  trackId: "violin",
  pitch,
  start: 1,
  end: 2,
  velocity: 72,
});

describe("instrument ranges", () => {
  it("uses standard ranges for split instruments and permits explicitly unbounded sides", () => {
    expect(trackPitchRange(violin)).toEqual({ low: 55, high: 103 });
    expect(trackPitchRange({ ...violin, rangeLow: null, rangeHigh: 90 })).toEqual({
      low: null,
      high: 90,
    });
  });

  it("selects notes outside range and excludes percussion", () => {
    const low = note("low", 54);
    const high = note("high", 104);
    const inRange = note("in", 55);
    const drums = note("drum", 30, "drums");
    const drumTrack: ProjectTrack = { id: "drums", name: "Drums", instrument: "drums", volume: 127 };
    expect(noteIsOutOfRange(low, violin)).toBe(true);
    expect(notesOutOfRange([low, high, inRange, drums], [violin, drumTrack])).toEqual([low, high]);
  });

  it("folds by octaves into range, preserving pitch class and returning impossible corrections", () => {
    expect(foldPitchIntoRange(30, { low: 36, high: 84 })).toBe(42);
    expect(foldPitchIntoRange(90, { low: 36, high: 84 })).toBe(78);
    expect(foldPitchIntoRange(60, { low: 61, high: 62 })).toBeNull();
  });

  it("previews and patches only octave-foldable notes while preserving their metadata", () => {
    const low = note("low", 43);
    const corrections = previewRangeCorrections([low], [{ ...violin, rangeLow: 55 }]);
    expect(corrections).toEqual([{ note: low, pitch: 55 }]);
    expect(rangeCorrectionPatch(corrections)).toEqual({
      update: [{ before: low, after: { ...low, pitch: 55 } }],
    });
  });
});
