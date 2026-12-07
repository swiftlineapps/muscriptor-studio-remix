import type { ChosenKey, ProjectNote, ProjectTrack } from "../api";
import { noteIsOutOfRange } from "./instrumentRanges";
import type { Patch } from "./noteStore";

export type TranspositionPreview = {
  patch: Patch;
  invalidPitches: ProjectNote[];
  outOfRange: ProjectNote[];
  changed: number;
};

export type KeyDirection = "shortest" | "up" | "down";

export function keyInterval(from: ChosenKey, to: ChosenKey, direction: KeyDirection): number {
  let interval = (to.tonic - from.tonic + 12) % 12;
  if (direction === "down" && interval !== 0) interval -= 12;
  if (direction === "shortest" && interval > 6) interval -= 12;
  return interval;
}

export function transposeKey(key: ChosenKey, semitones: number): ChosenKey {
  return {
    ...key,
    tonic: ((key.tonic + semitones) % 12 + 12) % 12,
  };
}

export function previewSongTranspose(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
  semitones: number,
): TranspositionPreview {
  if (!Number.isInteger(semitones)) {
    return { patch: {}, invalidPitches: [], outOfRange: [], changed: 0 };
  }
  const pitched = notes.filter((note) => note.instrument !== "drums");
  const invalidPitches = pitched.filter(
    (note) => note.pitch + semitones < 0 || note.pitch + semitones > 127,
  );
  const valid = pitched.filter((note) => !invalidPitches.includes(note));
  const update =
    semitones === 0
      ? []
      : valid.map((before) => ({ before, after: { ...before, pitch: before.pitch + semitones } }));
  const trackFor = (note: ProjectNote) =>
    tracks.find((track) => track.id === note.trackId) ??
    tracks.find((track) => track.instrument === note.instrument);
  const outOfRange = valid.filter((note) =>
    noteIsOutOfRange({ ...note, pitch: note.pitch + semitones }, trackFor(note)),
  );
  return {
    patch: { update },
    invalidPitches,
    outOfRange,
    changed: update.length,
  };
}
