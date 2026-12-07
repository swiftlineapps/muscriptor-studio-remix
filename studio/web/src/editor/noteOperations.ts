import type { ProjectNote } from "../api";
import type { Patch } from "./noteStore";
import { MIN_NOTE_SEC } from "./gestures";
import { trackIdOf } from "./tracks";

export type MergeResult = { patch: Patch; warnings: string[]; reason?: string };

/** Merge same-pitch notes on one track, reporting gaps and outside overlaps. */
export function mergeNotePatch(
  notes: ProjectNote[],
  selectedIds: ReadonlySet<string>,
  largeGapSec = 0.5,
): MergeResult {
  const selected = notes
    .filter((note) => selectedIds.has(note.id))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (selected.length < 2) return { patch: {}, warnings: [], reason: "Select at least two notes." };
  const first = selected[0];
  if (first.instrument === "drums") {
    return { patch: {}, warnings: [], reason: "Unpitched drum hits cannot be merged." };
  }
  if (
    selected.some(
      (note) => note.pitch !== first.pitch || trackIdOf(note) !== trackIdOf(first),
    )
  ) {
    return { patch: {}, warnings: [], reason: "Notes must have the same pitch and track." };
  }

  const warnings: string[] = [];
  let coveredEnd = first.end;
  for (const note of selected.slice(1)) {
    if (note.start - coveredEnd > largeGapSec) warnings.push("The merge fills a long gap.");
    if (note.start < coveredEnd) warnings.push("The selected notes overlap.");
    coveredEnd = Math.max(coveredEnd, note.end);
  }
  const start = first.start;
  const end = Math.max(...selected.map((note) => note.end));
  if (
    notes.some(
      (note) =>
        !selectedIds.has(note.id) &&
        note.pitch === first.pitch &&
        trackIdOf(note) === trackIdOf(first) &&
        note.start < end &&
        note.end > start,
    )
  ) {
    warnings.push("The merged note overlaps another note on this track.");
  }

  const after = { ...first, start, end };
  return {
    patch: { update: [{ before: first, after }], remove: selected.slice(1) },
    warnings,
  };
}

/** Split one note into two notes at a stored-time boundary. */
export function splitNotePatch(
  note: ProjectNote,
  at: number,
  makeId: () => string = () => crypto.randomUUID(),
): Patch {
  if (note.instrument === "drums") return {};
  const tolerance = 1e-9;
  if (
    at - note.start < MIN_NOTE_SEC - tolerance ||
    note.end - at < MIN_NOTE_SEC - tolerance
  ) {
    return {};
  }
  return {
    update: [{ before: note, after: { ...note, end: at } }],
    add: [{ ...note, id: makeId(), start: at }],
  };
}

/** Set all selected note velocities; note velocities are not track volume. */
export function setVelocityPatch(
  notes: ProjectNote[],
  selectedIds: ReadonlySet<string>,
  velocity: number,
): Patch {
  if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) return {};
  const update = notes
    .filter((note) => selectedIds.has(note.id) && note.velocity !== velocity)
    .map((before) => ({ before, after: { ...before, velocity } }));
  return { update };
}
