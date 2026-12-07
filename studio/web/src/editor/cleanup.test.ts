import { describe, expect, it } from "vitest";
import type { ProjectNote, ProjectTrack } from "../api";
import type { BeatGrid } from "../pianoroll";
import { cleanupCandidates, cleanupPatch } from "./cleanup";
import { NoteStore } from "./noteStore";

const note = (
  id: string,
  start: number,
  end: number,
  extra: Partial<ProjectNote> = {},
): ProjectNote => ({
  id,
  instrument: "violin",
  trackId: "track",
  pitch: 60,
  start,
  end,
  ...extra,
});

const track: ProjectTrack = {
  id: "track",
  name: "Violin",
  instrument: "violin",
  volume: 127,
  rangeLow: 55,
  rangeHigh: 103,
};

const grid: BeatGrid = {
  bpm: 120,
  beats_per_bar: 4,
  first_downbeat: 0,
  onset_delay: 0.02,
  beat_subdivision: 4,
  steady: true,
  beats: null,
};

describe("assisted cleanup", () => {
  it("identifies short, quiet, nearby, duplicate and out-of-range notes", () => {
    const notes = [
      note("a", 1, 2, { pitch: 60, velocity: 72 }),
      note("b", 2.1, 3.1, { pitch: 60, velocity: 72 }),
      note("duplicate", 1.5, 2.5, { pitch: 60, velocity: 72 }),
      note("short", 4, 4.05, { pitch: 40, velocity: 24 }),
      note("drum", 5, 5.01, { instrument: "drums", pitch: 36, velocity: 10 }),
    ];
    const candidates = cleanupCandidates(notes, [track], {
      shorterThan: 0.08,
      quieterThan: 40,
      mergeWithin: 0.2,
    });

    expect(candidates.short.map(({ id }) => id)).toEqual(["short"]);
    expect(candidates.quiet.map(({ id }) => id)).toEqual(["short", "drum"]);
    expect(candidates.mergeGroups.map((group) => group.map(({ id }) => id))).toEqual([
      ["a", "duplicate", "b"],
    ]);
    expect(candidates.duplicates.map(({ id }) => id)).toEqual(["a", "b", "duplicate"]);
    expect(candidates.outOfRange.map(({ id }) => id)).toEqual(["short"]);
  });

  it("builds a preview patch and applies removals and merges as one undoable edit", () => {
    const notes = [
      note("a", 1, 2, { velocity: 72 }),
      note("b", 2.1, 3.1, { velocity: 72 }),
      note("short", 4, 4.05, { pitch: 64, velocity: 20 }),
    ];
    const options = {
      shorterThan: 0.08,
      quieterThan: 40,
      mergeWithin: 0.2,
      removeShort: true,
      removeQuiet: true,
      mergeNearby: true,
      quantizeSelected: false,
    };
    const patch = cleanupPatch(notes, new Set(), grid, options);
    const store = new NoteStore(notes);
    store.apply(patch);

    expect(store.notes).toEqual([{ ...notes[0], end: notes[1].end }]);
    store.undo();
    expect([...store.notes].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...notes].sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it("quantizes only selected note onsets while preserving duration and onset delay", () => {
    const selected = note("selected", 0.63, 1.13);
    const untouched = note("other", 1.2, 1.7);
    const patch = cleanupPatch(
      [selected, untouched],
      new Set(["selected"]),
      grid,
      {
        shorterThan: 0.08,
        quieterThan: 40,
        mergeWithin: 0,
        removeShort: false,
        removeQuiet: false,
        mergeNearby: false,
        quantizeSelected: true,
      },
    );

    expect(patch.update).toEqual([
      {
        before: selected,
        after: { ...selected, start: 0.645, end: 1.145 },
      },
    ]);
  });
});
