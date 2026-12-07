import type { ProjectNote, ProjectTrack } from "../api";
import { baseInstrument } from "../instruments";
import type { Patch } from "./noteStore";

export type PitchRange = { low: number | null; high: number | null };
export type RangeCorrection = { note: ProjectNote; pitch: number };

const STANDARD_RANGES: Record<string, { low: number; high: number }> = {
  acoustic_piano: { low: 21, high: 108 },
  electric_piano: { low: 21, high: 108 },
  acoustic_bass: { low: 28, high: 67 },
  electric_bass: { low: 28, high: 67 },
  acoustic_guitar: { low: 40, high: 88 },
  clean_electric_guitar: { low: 40, high: 88 },
  distorted_electric_guitar: { low: 40, high: 88 },
  cello: { low: 36, high: 84 },
  viola: { low: 48, high: 88 },
  violin: { low: 55, high: 103 },
};

export function defaultInstrumentRange(instrument: string): PitchRange | null {
  const range = STANDARD_RANGES[baseInstrument(instrument)];
  return range ? { ...range } : null;
}

export function trackPitchRange(track: ProjectTrack): PitchRange {
  const defaults = defaultInstrumentRange(track.instrument);
  return {
    low: track.rangeLow === undefined ? (defaults?.low ?? null) : track.rangeLow,
    high: track.rangeHigh === undefined ? (defaults?.high ?? null) : track.rangeHigh,
  };
}

export function noteIsOutOfRange(note: ProjectNote, track: ProjectTrack | undefined): boolean {
  if (note.instrument === "drums" || !track) return false;
  const { low, high } = trackPitchRange(track);
  return (low !== null && note.pitch < low) || (high !== null && note.pitch > high);
}

function trackForNote(note: ProjectNote, tracks: ProjectTrack[]): ProjectTrack | undefined {
  return tracks.find((track) => track.id === note.trackId) ??
    tracks.find((track) => track.instrument === note.instrument);
}

export function notesOutOfRange(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
  trackId?: string,
): ProjectNote[] {
  return notes.filter((note) => {
    const track = trackForNote(note, tracks);
    return (!trackId || track?.id === trackId) && noteIsOutOfRange(note, track);
  });
}

export function foldPitchIntoRange(pitch: number, range: PitchRange): number | null {
  if ((range.low === null || pitch >= range.low) && (range.high === null || pitch <= range.high)) {
    return pitch;
  }
  const candidates = Array.from({ length: 22 }, (_, index) => pitch + (index - 10) * 12)
    .filter((candidate) =>
      candidate >= 0 &&
      candidate <= 127 &&
      (range.low === null || candidate >= range.low) &&
      (range.high === null || candidate <= range.high),
    )
    .sort((a, b) => Math.abs(a - pitch) - Math.abs(b - pitch) || a - b);
  return candidates[0] ?? null;
}

export function previewRangeCorrections(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
): RangeCorrection[] {
  return notes.flatMap((note) => {
    if (note.instrument === "drums") return [];
    const track = trackForNote(note, tracks);
    if (!track || !noteIsOutOfRange(note, track)) return [];
    const pitch = foldPitchIntoRange(note.pitch, trackPitchRange(track));
    return pitch === null || pitch === note.pitch ? [] : [{ note, pitch }];
  });
}

export function rangeCorrectionPatch(corrections: RangeCorrection[]): Patch {
  return {
    update: corrections.map(({ note, pitch }) => ({
      before: note,
      after: { ...note, pitch },
    })),
  };
}
