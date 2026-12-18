import type { ChordSpan } from "../pianoroll";
import type { ProjectNote, ProjectTrack } from "../api";
import { nextTrackName } from "../instruments";

const ROOTS: Record<string, number> = {
  C: 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  F: 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
};

const INTERVALS: Record<string, number[]> = {
  "": [0, 4, 7],
  m: [0, 3, 7],
  "7": [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  dim: [0, 3, 6],
  sus4: [0, 5, 7],
};

export function createChordTrack(
  chords: ChordSpan[],
  onsetDelay: number,
  tracks: ProjectTrack[],
  makeId: () => string = () => crypto.randomUUID(),
): { track: ProjectTrack; notes: ProjectNote[] } {
  const instrument = tracks.some((track) => track.instrument === "acoustic_guitar")
    ? nextTrackName("acoustic_guitar", tracks.map((track) => track.instrument))
    : "acoustic_guitar";
  const track: ProjectTrack = {
    id: makeId(),
    name: "Song Chords",
    instrument,
    volume: 32,
  };
  const notes = chords.flatMap((chord) => {
    const root = ROOTS[chord.root];
    const intervals = INTERVALS[chord.quality];
    const start = chord.start + onsetDelay;
    const end = chord.end + onsetDelay;
    const noteStart = Math.max(0, start);
    if (
      root === undefined ||
      !intervals ||
      !Number.isFinite(noteStart) ||
      !Number.isFinite(end) ||
      end <= noteStart
    ) {
      return [];
    }
    const rootPitch = 60 + root;
    return intervals.map((interval): ProjectNote => ({
      id: makeId(),
      trackId: track.id,
      instrument,
      pitch: rootPitch + interval,
      start: noteStart,
      end,
      velocity: 80,
    }));
  });
  return { track, notes };
}
