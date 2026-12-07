import { describe, expect, it } from "vitest";
import type { ProjectNote, ProjectTrack } from "../api";
import { defaultMaxPolyphony, maxPolyphony, notesExceedingPolyphony, polyphonyConflicts } from "./polyphony";

const track: ProjectTrack = {
  id: "voice",
  name: "Voice",
  instrument: "voice",
  volume: 127,
};

function note(id: string, start: number, end: number, trackId = "voice"): ProjectNote {
  return { id, trackId, instrument: "voice", pitch: 60, start, end };
}

describe("track polyphony", () => {
  it("uses configured and instrument-specific defaults", () => {
    expect(defaultMaxPolyphony(track)).toBe(1);
    expect(defaultMaxPolyphony({ ...track, instrument: "acoustic_guitar" })).toBe(6);
    expect(defaultMaxPolyphony({ ...track, instrument: "acoustic_bass" })).toBe(4);
    expect(defaultMaxPolyphony({
      ...track,
      customInstrumentId: "uke",
      instrument: "custom_uke",
    }, [{
      id: "uke",
      name: "Ukulele",
      soundfontId: null,
      bankMSB: 0,
      bankLSB: 0,
      program: 24,
      gmFallbackProgram: 24,
      clef: "treble",
      tuning: "ukulele",
      alternativeTunings: ["ukulele_low_g"],
      fretCount: 15,
      rangeLow: 55,
      rangeHigh: 81,
    }])).toBe(4);
    expect(maxPolyphony({ ...track, maxPolyphony: 3 })).toBe(3);
    expect(maxPolyphony({ ...track, maxPolyphony: null })).toBeNull();
  });

  it("finds interval overlaps and does not count notes touching at an endpoint", () => {
    const notes = [
      note("a", 0, 0.5),
      note("b", 1.5, 2),
      note("c", 0.5, 1.5),
    ];
    expect(polyphonyConflicts(notes, [track])).toEqual([]);
    const overlapping = [...notes, note("d", 0.75, 1.25)];
    expect(polyphonyConflicts(overlapping, [track])).toEqual([
      { trackId: "voice", start: 0.75, limit: 1, noteIds: ["c", "d"] },
    ]);
    expect(notesExceedingPolyphony(overlapping, [track]).map((n) => n.id).sort()).toEqual([
      "c", "d",
    ]);
  });

  it("honors independent stable track IDs and configurable unlimited polyphony", () => {
    const other: ProjectTrack = { id: "other", name: "Other", instrument: "voice", volume: 127 };
    const notes = [note("a", 0, 2), note("b", 0, 2, "other")];
    expect(polyphonyConflicts(notes, [track, other])).toEqual([]);
    expect(polyphonyConflicts(
      [note("a", 0, 2), note("b", 0, 2)],
      [{ ...track, maxPolyphony: null }],
    )).toEqual([]);
  });
});
