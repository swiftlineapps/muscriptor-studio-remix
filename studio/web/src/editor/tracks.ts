import type { ProjectDoc, ProjectNote, ProjectTrack } from "../api";
import { displayName } from "../instruments";
import { customInstrumentForTrack, withBuiltinInstruments } from "../customInstruments";
import { defaultInstrumentRange } from "./instrumentRanges";

/** Legacy notes use their instrument string as their implicit track identity. */
export const trackIdOf = (note: ProjectNote) => note.trackId ?? note.instrument;

const legacyId = (instrument: string) => `legacy:${instrument}`;

function volume(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(127, Math.round(value)))
    : 127;
}

/**
 * Give old projects an explicit track catalog and stable note references.
 * The legacy instrument string remains intact as an export-compatible alias.
 */
export function normalizeProject(doc: ProjectDoc): ProjectDoc {
  const customInstruments = withBuiltinInstruments(doc.customInstruments);
  const tracks = new Map<string, ProjectTrack>();
  for (const raw of doc.tracks ?? []) {
    const id = raw.id || legacyId(raw.instrument);
    const track = {
      ...raw,
      id,
      name: raw.name || displayName(raw.instrument),
      volume: volume(raw.volume ?? doc.trackVolumes?.[raw.instrument]),
    };
    const custom = customInstrumentForTrack(track, customInstruments);
    const defaults = defaultInstrumentRange(raw.instrument);
    tracks.set(id, {
      ...track,
      rangeLow: raw.rangeLow === undefined ? (custom?.rangeLow ?? defaults?.low ?? null) : raw.rangeLow,
      rangeHigh: raw.rangeHigh === undefined ? (custom?.rangeHigh ?? defaults?.high ?? null) : raw.rangeHigh,
    });
  }

  const notes = doc.notes.map((note) => {
    let track = note.trackId ? tracks.get(note.trackId) : undefined;
    if (!note.trackId) {
      track = [...tracks.values()].find((candidate) => candidate.instrument === note.instrument);
    }
    if (!track) {
      const id = note.trackId ?? legacyId(note.instrument);
      const defaults = defaultInstrumentRange(note.instrument);
      track = {
        id,
        name: displayName(note.instrument),
        instrument: note.instrument,
        volume: volume(doc.trackVolumes?.[note.instrument]),
        rangeLow: defaults?.low ?? null,
        rangeHigh: defaults?.high ?? null,
      };
      tracks.set(id, track);
    }
    return { ...note, trackId: track.id };
  });

  return {
    ...doc,
    notes,
    tracks: [...tracks.values()],
    customInstruments,
    soundfonts: doc.soundfonts ?? [],
  };
}

/** The current notes belonging to a stable track, including legacy fixtures. */
export function notesOnTrack(notes: ProjectNote[], trackId: string): ProjectNote[] {
  return notes.filter((note) => trackIdOf(note) === trackId || note.instrument === trackId);
}
