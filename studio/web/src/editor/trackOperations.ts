import type { ProjectNote, ProjectTrack } from "../api";
import type { Patch } from "./noteStore";
import { baseInstrument, displayName, nextTrackName } from "../instruments";
import { trackIdOf } from "./tracks";

/** Create a uniquely named track that keeps the source track's sound and level. */
export function extractedTrack(
  source: ProjectTrack,
  tracks: ProjectTrack[],
  makeId: () => string = () => crypto.randomUUID(),
): ProjectTrack {
  const instrument = nextTrackName(source.instrument, tracks.map((track) => track.instrument));
  return {
    id: makeId(),
    name: source.customInstrumentId ? `${source.name} 2` : displayName(instrument),
    instrument,
    volume: source.volume,
    ...(source.customInstrumentId ? { customInstrumentId: source.customInstrumentId } : {}),
    ...(source.rangeLow !== undefined ? { rangeLow: source.rangeLow } : {}),
    ...(source.rangeHigh !== undefined ? { rangeHigh: source.rangeHigh } : {}),
  };
}

/** Move selected notes to an existing track without changing musical data. */
export function moveNotesToTrack(
  notes: ProjectNote[],
  selected: ReadonlySet<string>,
  target: ProjectTrack,
): Patch {
  return {
    update: notes
      .filter((note) => selected.has(note.id) && trackIdOf(note) !== target.id)
      .map((before) => ({
        before,
        after: { ...before, trackId: target.id, instrument: target.instrument },
      })),
  };
}

/** Extract selected notes and their new track in one reversible patch. */
export function extractNotesToTrack(
  notes: ProjectNote[],
  selected: ReadonlySet<string>,
  source: ProjectTrack,
  target: ProjectTrack,
): Patch {
  const sourceIds = new Set(
    notes.filter((note) => selected.has(note.id) && trackIdOf(note) === source.id).map((note) => note.id),
  );
  const moved = moveNotesToTrack(notes, sourceIds, target);
  return moved.update?.length ? { ...moved, addTrack: [target] } : {};
}

/** Copy selected notes to another track, retaining note data and assigning new IDs. */
export function copyNotesToTrack(
  notes: ProjectNote[],
  selected: ReadonlySet<string>,
  target: ProjectTrack,
  makeId: () => string = () => crypto.randomUUID(),
): Patch {
  const add = notes
    .filter((note) => selected.has(note.id))
    .map((note) => ({
      ...note,
      id: makeId(),
      trackId: target.id,
      instrument: target.instrument,
    }));
  return add.length ? { add } : {};
}

/** Remove a track and all its notes in one reversible edit. */
export function deleteTrackPatch(notes: ProjectNote[], track: ProjectTrack): Patch {
  return {
    remove: notes.filter((note) => trackIdOf(note) === track.id),
    removeTrack: [track],
  };
}

/** Reassign a complete source track into separated destination voices atomically. */
export function separateTrackPatch(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
  source: ProjectTrack,
  groups: ProjectNote[][],
  destination: ProjectTrack,
  name: string,
  preserveBackup: boolean,
  makeId: () => string = () => crypto.randomUUID(),
): Patch {
  const sourceNotes = notes.filter((note) => trackIdOf(note) === source.id);
  const assigned = groups.flat();
  const assignedIds = new Set(assigned.map((note) => note.id));
  if (
    !sourceNotes.length ||
    !groups.length ||
    assigned.length !== sourceNotes.length ||
    assignedIds.size !== sourceNotes.length ||
    sourceNotes.some((note) => !assignedIds.has(note.id))
  ) return {};

  const usedInstruments = tracks.map((track) => track.instrument);
  const outputs = groups.map((_, index) => {
    let instrument = destination.instrument;
    if (index > 0 || destination.id !== source.id) {
      instrument = nextTrackName(baseInstrument(destination.instrument), usedInstruments);
      usedInstruments.push(instrument);
    }
    const track: ProjectTrack = {
      ...destination,
      id: index === 0 ? source.id : makeId(),
      name: index === 0 ? name.trim() || source.name : `${name.trim() || source.name} ${index + 1}`,
      instrument,
      volume: index === 0 ? source.volume : destination.volume,
    };
    return track;
  });

  const byNote = new Map<string, ProjectTrack>();
  groups.forEach((group, index) => group.forEach((note) => byNote.set(note.id, outputs[index])));
  const updates = sourceNotes.flatMap((before) => {
    const target = byNote.get(before.id);
    return target
      ? [{ before, after: { ...before, trackId: target.id, instrument: target.instrument } }]
      : [];
  });
  const beforeSource = tracks.find((track) => track.id === source.id) ?? source;
  const first = outputs[0];
  const updateTrack = beforeSource.id === first.id && (
    beforeSource.instrument !== first.instrument ||
    beforeSource.name !== first.name ||
    beforeSource.customInstrumentId !== first.customInstrumentId ||
    beforeSource.maxPolyphony !== first.maxPolyphony ||
    beforeSource.muted !== first.muted ||
    beforeSource.rangeLow !== first.rangeLow ||
    beforeSource.rangeHigh !== first.rangeHigh
  ) ? [{ before: beforeSource, after: first }] : [];
  const addTrack = outputs.slice(1);
  let add: ProjectNote[] = [];
  if (preserveBackup) {
    const backupInstrument = nextTrackName(baseInstrument(source.instrument), [...usedInstruments]);
    const backup: ProjectTrack = {
      ...source,
      id: makeId(),
      name: `${source.name} backup`,
      instrument: backupInstrument,
      muted: true,
    };
    addTrack.push(backup);
    add = sourceNotes.map((note) => ({
      ...note,
      id: makeId(),
      trackId: backup.id,
      instrument: backup.instrument,
    }));
  }
  return {
    update: updates,
    updateTrack,
    addTrack,
    ...(add.length ? { add } : {}),
  };
}
