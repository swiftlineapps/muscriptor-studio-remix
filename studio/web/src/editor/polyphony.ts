import type { CustomInstrument, ProjectNote, ProjectTrack } from "../api";
import { baseInstrument } from "../instruments";
import { trackIdOf } from "./tracks";

export type PolyphonyConflict = {
  trackId: string;
  start: number;
  limit: number;
  noteIds: string[];
};

const LIMITS: Record<string, number> = {
  voice: 1,
  acoustic_guitar: 6,
  clean_electric_guitar: 6,
  distorted_electric_guitar: 6,
  acoustic_bass: 4,
  electric_bass: 4,
  violin: 1,
  viola: 1,
  cello: 1,
  contrabass: 1,
};

export function defaultMaxPolyphony(
  track: ProjectTrack,
  customInstruments: CustomInstrument[] = [],
): number {
  const custom = customInstruments.find((item) => item.id === track.customInstrumentId);
  if (custom?.tuning?.startsWith("ukulele")) return 4;
  return LIMITS[baseInstrument(track.instrument)] ?? 10;
}

export function maxPolyphony(
  track: ProjectTrack,
  customInstruments: CustomInstrument[] = [],
): number | null {
  const configured = track.maxPolyphony;
  if (configured === null) return null;
  return configured === undefined
    ? defaultMaxPolyphony(track, customInstruments)
    : Math.max(1, Math.min(64, Math.round(configured)));
}

export function polyphonyConflicts(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
  customInstruments: CustomInstrument[] = [],
  onlyTrackId?: string,
): PolyphonyConflict[] {
  const conflicts: PolyphonyConflict[] = [];
  for (const track of tracks) {
    if (onlyTrackId && track.id !== onlyTrackId) continue;
    const limit = maxPolyphony(track, customInstruments);
    if (limit === null) continue;
    const relevant = notes.filter(
      (note) => trackIdOf(note) === track.id && note.end > note.start,
    );
    const events = relevant
      .flatMap((note) => [
        { time: note.start, start: true, note },
        { time: note.end, start: false, note },
      ])
      .sort((a, b) => a.time - b.time || Number(a.start) - Number(b.start));
    const active = new Map<string, ProjectNote>();
    for (let at = 0; at < events.length; ) {
      const time = events[at].time;
      const sameTime: typeof events = [];
      while (at < events.length && events[at].time === time) sameTime.push(events[at++]);
      for (const event of sameTime) if (!event.start) active.delete(event.note.id);
      for (const event of sameTime) if (event.start) active.set(event.note.id, event.note);
      if (active.size > limit) {
        conflicts.push({
          trackId: track.id,
          start: time,
          limit,
          noteIds: [...active.keys()].sort(),
        });
      }
    }
  }
  return conflicts;
}

export function notesExceedingPolyphony(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
  customInstruments: CustomInstrument[] = [],
  onlyTrackId?: string,
): ProjectNote[] {
  const ids = new Set(
    polyphonyConflicts(notes, tracks, customInstruments, onlyTrackId)
      .flatMap((conflict) => conflict.noteIds),
  );
  return notes.filter((note) => ids.has(note.id));
}
