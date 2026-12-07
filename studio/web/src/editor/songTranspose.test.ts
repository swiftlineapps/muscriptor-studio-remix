import { describe, expect, it } from "vitest";
import type { ChosenKey, ProjectNote, ProjectTrack } from "../api";
import { keyInterval, previewSongTranspose, transposeKey } from "./songTranspose";

const note = (id: string, instrument: string, pitch: number, trackId: string): ProjectNote => ({
  id,
  instrument,
  trackId,
  pitch,
  start: 1.25,
  end: 2.5,
  velocity: 83,
});

describe("whole-song transposition", () => {
  it("chooses shortest, upward and downward intervals between major or minor keys", () => {
    const cMajor: ChosenKey = { tonic: 0, mode: "major" };
    const gMajor: ChosenKey = { tonic: 7, mode: "major" };
    expect(keyInterval(cMajor, gMajor, "shortest")).toBe(-5);
    expect(keyInterval(cMajor, gMajor, "up")).toBe(7);
    expect(keyInterval(cMajor, gMajor, "down")).toBe(-5);
    expect(keyInterval({ tonic: 9, mode: "minor" }, { tonic: 2, mode: "minor" }, "shortest")).toBe(5);
    expect(transposeKey({ tonic: 11, mode: "minor" }, 2)).toEqual({ tonic: 1, mode: "minor" });
  });

  it("transposes pitched tracks equally, preserves note data and excludes drums", () => {
    const guitar: ProjectTrack = {
      id: "guitar",
      name: "Guitar",
      instrument: "acoustic_guitar",
      volume: 67,
      rangeLow: 40,
      rangeHigh: 88,
    };
    const notes = [
      note("a", "acoustic_guitar", 60, guitar.id),
      note("b", "violin", 72, "violin"),
      note("drum", "drums", 36, "drums"),
    ];
    const result = previewSongTranspose(notes, [guitar], 2);

    expect(result.invalidPitches).toEqual([]);
    expect(result.outOfRange).toEqual([]);
    expect(result.patch.update).toEqual([
      { before: notes[0], after: { ...notes[0], pitch: 62 } },
      { before: notes[1], after: { ...notes[1], pitch: 74 } },
    ]);
  });

  it("reports invalid MIDI pitches without clamping and warns for instrument ranges", () => {
    const guitar: ProjectTrack = {
      id: "guitar",
      name: "Guitar",
      instrument: "acoustic_guitar",
      volume: 67,
      rangeLow: 40,
      rangeHigh: 88,
    };
    const notes = [
      note("invalid", "violin", 126, "violin"),
      note("out", "acoustic_guitar", 86, guitar.id),
    ];
    const result = previewSongTranspose(notes, [guitar], 4);

    expect(result.invalidPitches.map(({ id }) => id)).toEqual(["invalid"]);
    expect(result.outOfRange.map(({ id }) => id)).toEqual(["out"]);
    expect(result.patch.update).toEqual([
      { before: notes[1], after: { ...notes[1], pitch: 90 } },
    ]);
  });
});
