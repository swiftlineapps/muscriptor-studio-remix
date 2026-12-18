import type { ProjectNote, ProjectTrack } from "../api";
import { nextTrackName } from "../instruments";
import type { Patch } from "./noteStore";

/** Drum notes are GM drum-map pitches, so they never trade places with pitched ones. */
export const DRUMS = "drums";

/** Whether the track of `name` can be changed to another instrument. */
export const canChangeInstrument = (name: string) => name !== DRUMS;

/** What the track of `from` can become: every pitched instrument but itself. */
export function instrumentTargets(available: string[], from: string): string[] {
  return available.filter((name) => name !== from && name !== DRUMS);
}

/** Keep a changed track independent when another track already uses the instrument. */
export function independentInstrument(
  instrument: string,
  tracks: ProjectTrack[],
  sourceTrackId?: string,
): string {
  if (!tracks.some((track) => track.instrument === instrument && track.id !== sourceTrackId)) {
    return instrument;
  }
  return nextTrackName(instrument, tracks.map((track) => track.instrument));
}

/**
 * Change the instrument on every note of `from`, as one undo step. Track IDs,
 * note IDs, pitches and times are preserved.
 */
export function changeInstrument(notes: ProjectNote[], from: string, to: string): Patch {
  if (from === to || !canChangeInstrument(from) || !canChangeInstrument(to)) return {};
  return {
    update: notes
      .filter((n) => n.instrument === from)
      .map((before) => ({
        before,
        after: { ...before, instrument: to },
      })),
  };
}

/** Mute or solo state follows the track when its instrument identity changes. */
export function movedFlag(set: Set<string>, from: string, to: string): Set<string> {
  if (!set.has(from)) return set;
  const next = new Set(set);
  next.delete(from);
  next.add(to);
  return next;
}

/** Restore the source track's mute or solo state when an instrument change is undone. */
export function restoredFlag(
  set: Set<string>,
  from: string,
  to: string,
  had: boolean,
): Set<string> {
  if (!had) return set;
  const next = new Set(set);
  next.delete(to);
  next.add(from);
  return next;
}
