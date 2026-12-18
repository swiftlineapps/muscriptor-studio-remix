import { describe, expect, it } from "vitest";
import type { ChordSpan } from "../pianoroll";
import type { ProjectTrack } from "../api";
import { createChordTrack } from "./chordTrack";

const chord = (root: string, quality: string, start: number, end: number): ChordSpan => ({
  root,
  quality,
  start,
  end,
  label: `${root}${quality}`,
  numeral: null,
});

describe("createChordTrack", () => {
  it("builds simple chord tones from full-song chord spans and preserves timing offset", () => {
    let id = 0;
    const result = createChordTrack(
      [chord("C", "", 0, 2), chord("A", "m7", 2, 4)],
      0.08,
      [],
      () => `id-${id++}`,
    );

    expect(result.track).toMatchObject({
      name: "Song Chords",
      instrument: "acoustic_guitar",
      volume: 32,
    });
    expect(result.notes.map((note) => note.pitch)).toEqual([60, 64, 67, 69, 72, 76, 79]);
    expect(result.notes[0]).toMatchObject({
      trackId: result.track.id,
      instrument: result.track.instrument,
      start: 0.08,
      end: 2.08,
      velocity: 80,
    });
    expect(result.notes[3]).toMatchObject({ start: 2.08, end: 4.08 });
  });

  it("keeps the chord track separate when acoustic guitar is already present", () => {
    const guitar: ProjectTrack = {
      id: "guitar",
      name: "Guitar",
      instrument: "acoustic_guitar",
      volume: 127,
    };
    const result = createChordTrack([chord("Bb", "7", 0, 1)], 0, [guitar], () => "new-id");

    expect(result.track.instrument).toBe("acoustic_guitar#2");
    expect(result.notes.map((note) => note.pitch)).toEqual([70, 74, 77, 80]);
  });

  it("ignores invalid chord spans rather than creating unusable notes", () => {
    const result = createChordTrack([chord("C", "unknown", 0, 1), chord("D", "", 2, 2)], 0, [], () => "id");
    expect(result.notes).toEqual([]);
  });
});
