import type { BeatGrid } from "../pianoroll";
import type { ProjectNote, ProjectTrack } from "../api";
import { mergeNotePatch } from "./noteOperations";
import { snapTime } from "./snap";
import { trackIdOf } from "./tracks";
import { notesOutOfRange } from "./instrumentRanges";
import type { Patch } from "./noteStore";

export type CleanupOptions = {
  shorterThan: number;
  quieterThan: number;
  mergeWithin: number;
  removeShort: boolean;
  removeQuiet: boolean;
  mergeNearby: boolean;
  quantizeSelected: boolean;
};

export type CleanupCandidates = {
  short: ProjectNote[];
  quiet: ProjectNote[];
  mergeGroups: ProjectNote[][];
  duplicates: ProjectNote[];
  outOfRange: ProjectNote[];
};

export const DEFAULT_CLEANUP_OPTIONS: CleanupOptions = {
  shorterThan: 0.08,
  quieterThan: 40,
  mergeWithin: 0.15,
  removeShort: false,
  removeQuiet: false,
  mergeNearby: false,
  quantizeSelected: false,
};

function nearbyGroups(notes: ProjectNote[], gap: number): ProjectNote[][] {
  const grouped = new Map<string, ProjectNote[]>();
  for (const note of notes) {
    if (note.instrument === "drums") continue;
    const key = `${trackIdOf(note)}:${note.pitch}`;
    grouped.set(key, [...(grouped.get(key) ?? []), note]);
  }
  const result: ProjectNote[][] = [];
  for (const group of grouped.values()) {
    const sorted = group.sort((a, b) => a.start - b.start || a.end - b.end);
    let current: ProjectNote[] = [];
    let coveredEnd = -Infinity;
    for (const note of sorted) {
      if (current.length && note.start - coveredEnd > gap) {
        if (current.length > 1) result.push(current);
        current = [];
      }
      current.push(note);
      coveredEnd = Math.max(coveredEnd, note.end);
    }
    if (current.length > 1) result.push(current);
  }
  return result;
}

function duplicateNotes(notes: ProjectNote[]): ProjectNote[] {
  const grouped = new Map<string, ProjectNote[]>();
  for (const note of notes) {
    if (note.instrument === "drums") continue;
    const key = `${trackIdOf(note)}:${note.pitch}`;
    grouped.set(key, [...(grouped.get(key) ?? []), note]);
  }
  const duplicateIds = new Set<string>();
  for (const group of grouped.values()) {
    const sorted = group.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length && sorted[j].start < sorted[i].end; j++) {
        if (sorted[j].end > sorted[i].start) {
          duplicateIds.add(sorted[i].id);
          duplicateIds.add(sorted[j].id);
        }
      }
    }
  }
  return notes.filter((note) => duplicateIds.has(note.id));
}

export function cleanupCandidates(
  notes: ProjectNote[],
  tracks: ProjectTrack[],
  options: Pick<CleanupOptions, "shorterThan" | "quieterThan" | "mergeWithin">,
): CleanupCandidates {
  return {
    short: notes.filter(
      (note) => note.instrument !== "drums" && note.end - note.start < options.shorterThan,
    ),
    quiet: notes.filter((note) => (note.velocity ?? 100) < options.quieterThan),
    mergeGroups: nearbyGroups(notes, Math.max(0, options.mergeWithin)),
    duplicates: duplicateNotes(notes),
    outOfRange: notesOutOfRange(notes, tracks),
  };
}

export function cleanupPatch(
  notes: ProjectNote[],
  selectedIds: ReadonlySet<string>,
  grid: BeatGrid | null,
  options: CleanupOptions,
): Patch {
  const candidates = cleanupCandidates(notes, [], options);
  const removeIds = new Set<string>();
  if (options.removeShort) for (const note of candidates.short) removeIds.add(note.id);
  if (options.removeQuiet) for (const note of candidates.quiet) removeIds.add(note.id);
  const remove = notes.filter((note) => removeIds.has(note.id));
  const retained = notes.filter((note) => !removeIds.has(note.id));
  const update: NonNullable<Patch["update"]> = [];
  const mergeRemoved: ProjectNote[] = [];
  const mergedIds = new Set<string>();

  if (options.mergeNearby) {
    for (const group of nearbyGroups(retained, Math.max(0, options.mergeWithin))) {
      const ids = new Set(group.map((note) => note.id));
      const result = mergeNotePatch(notes, ids, options.mergeWithin);
      if (result.reason) continue;
      update.push(...(result.patch.update ?? []));
      mergeRemoved.push(...(result.patch.remove ?? []));
      for (const note of group) mergedIds.add(note.id);
    }
  }

  if (options.quantizeSelected && grid) {
    const delay = grid.onset_delay ?? 0;
    for (const note of retained) {
      if (!selectedIds.has(note.id) || mergedIds.has(note.id)) continue;
      const start = Math.max(0, snapTime(note.start - delay, grid) + delay);
      const shift = start - note.start;
      if (Math.abs(shift) < 1e-9) continue;
      update.push({ before: note, after: { ...note, start, end: note.end + shift } });
    }
  }
  return { update, remove: [...remove, ...mergeRemoved] };
}
