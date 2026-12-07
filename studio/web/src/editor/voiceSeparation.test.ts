import { describe, expect, it } from "vitest";
import type { ProjectNote } from "../api";
import { separateVoices } from "./voiceSeparation";

function notes(rows: number[][]): ProjectNote[] {
  return rows.map(([pitch, start, end], index) => ({
    id: `n${index}`,
    trackId: "source",
    instrument: "violin",
    pitch,
    start,
    end,
    velocity: 80 + index,
  }));
}

function conserved(result: ReturnType<typeof separateVoices>, source: ProjectNote[]) {
  const flattened = result.groups.flat();
  expect(flattened.map((note) => note.id).sort()).toEqual(source.map((note) => note.id).sort());
  expect(new Set(flattened.map((note) => note.id)).size).toBe(source.length);
  for (const note of source) {
    expect(flattened.find((candidate) => candidate.id === note.id)).toEqual(note);
  }
}

describe("deterministic voice separation", () => {
  it("separates two simultaneous monophonic melodies into independent tracks", () => {
    const source = notes([
      [48, 0, 0.8], [72, 0, 0.4],
      [50, 1, 1.8], [74, 0.5, 0.9],
      [52, 2, 2.8], [76, 1.5, 1.9],
    ]);
    const result = separateVoices(source, { mode: "voices", voiceCount: 2 });
    expect(result.groups).toHaveLength(2);
    expect(result.overloadedIds.size).toBe(0);
    conserved(result, source);
  });

  it("penalizes voice crossing while keeping the register order coherent", () => {
    const source = notes([
      [60, 0, 0.8], [72, 0, 0.8],
      [66, 1, 1.8], [67, 1, 1.8],
      [73, 2, 2.8], [61, 2, 2.8],
    ]);
    const result = separateVoices(source, { mode: "voices", voiceCount: 2 });
    expect(result.groups.map((group) => group.map((note) => note.pitch))).toEqual([
      [60, 66, 61],
      [72, 67, 73],
    ]);
    conserved(result, source);
  });

  it("uses interval overlap, including sustained notes over later onsets", () => {
    const source = notes([[60, 0, 2], [64, 1, 1.5], [62, 2, 3]]);
    const result = separateVoices(source, { mode: "automatic" });
    expect(result.groups).toHaveLength(2);
    expect(result.overloadedIds.size).toBe(0);
    conserved(result, source);
  });

  it("separates melody and harmony by the configured pitch threshold despite different rhythms", () => {
    const source = notes([[72, 0, 0.5], [48, 0, 1], [74, 0.75, 1.25], [52, 1.5, 2]]);
    const result = separateVoices(source, { mode: "melody_harmony", pitchThreshold: 65 });
    expect(result.labels).toEqual(["Melody", "Harmony"]);
    expect(result.groups.map((group) => group.map((note) => note.pitch))).toEqual([[72, 74], [48, 52]]);
    conserved(result, source);
  });

  it("distributes five-note ukulele and seven-note guitar chords across playable-size tracks", () => {
    const uke = notes([55, 60, 64, 67, 72].map((pitch) => [pitch, 0, 1]));
    const guitar = notes([40, 45, 50, 55, 59, 64, 67].map((pitch) => [pitch, 0, 1]));
    for (const [source, capacity] of [[uke, 4], [guitar, 6]] as const) {
      const result = separateVoices(source, {
        mode: "playable_strings",
        stringCount: capacity,
        maxPolyphonyPerTrack: capacity,
      });
      expect(result.groups).toHaveLength(2);
      expect(result.groups.every((group) => group.length <= capacity)).toBe(true);
      expect(result.overloadedIds.size).toBe(0);
      conserved(result, source);
    }
  });

  it("reports an explicit voice-count conflict without losing notes", () => {
    const source = notes([[48, 0, 1], [60, 0, 1], [72, 0, 1]]);
    const result = separateVoices(source, { mode: "voices", voiceCount: 2 });
    expect(result.overloadedIds.size).toBe(1);
    conserved(result, source);
  });

  it("reports ambiguous assignments and enforces destination polyphony limits", () => {
    const samePitch = notes([[60, 0, 1], [60, 0, 1]]);
    const ambiguous = separateVoices(samePitch, { mode: "voices", voiceCount: 2 });
    expect(ambiguous.ambiguousIds.size).toBeGreaterThan(0);
    conserved(ambiguous, samePitch);

    const chord = notes([[48, 0, 1], [55, 0, 1], [60, 0, 1]]);
    const limited = separateVoices(chord, {
      mode: "voices",
      voiceCount: 1,
      maxPolyphonyPerTrack: 2,
    });
    expect(limited.overloadedIds.size).toBe(1);
    conserved(limited, chord);
  });
});
