import { describe, expect, it } from "vitest";
import type { ProjectNote } from "../api";
import { mergeNotePatch, setVelocityPatch, splitNotePatch } from "./noteOperations";

const note = (id: string, start: number, end: number, extra: Partial<ProjectNote> = {}): ProjectNote => ({
  id,
  instrument: "violin",
  pitch: 60,
  start,
  end,
  ...extra,
});

describe("note operations", () => {
  it("merges same-pitch notes on a track and reports gaps and outside overlaps", () => {
    const notes = [
      note("first", 1, 2, { trackId: "track-a" }),
      note("second", 3, 4, { trackId: "track-a" }),
      note("other", 2.5, 2.75, { trackId: "track-a" }),
    ];
    const result = mergeNotePatch(notes, new Set(["first", "second"]));

    expect(result.reason).toBeUndefined();
    expect(result.warnings).toEqual([
      "The merge fills a long gap.",
      "The merged note overlaps another note on this track.",
    ]);
    expect(result.patch.update?.[0]).toEqual({
      before: notes[0],
      after: { ...notes[0], end: 4 },
    });
    expect(result.patch.remove).toEqual([notes[1]]);
  });

  it("rejects mixed pitches, tracks and unpitched drum hits", () => {
    expect(
      mergeNotePatch([note("a", 0, 1), note("b", 1, 2, { pitch: 61 })], new Set(["a", "b"])).reason,
    ).toMatch(/same pitch and track/);
    expect(
      mergeNotePatch(
        [note("a", 0, 1, { trackId: "a" }), note("b", 1, 2, { trackId: "b" })],
        new Set(["a", "b"]),
      ).reason,
    ).toMatch(/same pitch and track/);
    expect(
      mergeNotePatch(
        [note("a", 0, 1, { instrument: "drums" }), note("b", 1, 2, { instrument: "drums" })],
        new Set(["a", "b"]),
      ).reason,
    ).toMatch(/drum hits/);
  });

  it("splits only when both fragments meet the minimum duration", () => {
    const original = note("a", 1, 2);
    expect(splitNotePatch(original, 1.02)).toEqual({});
    expect(splitNotePatch(original, 1.03, () => "boundary")).not.toEqual({});
    expect(splitNotePatch(original, 1.5, () => "b")).toEqual({
      update: [{ before: original, after: { ...original, end: 1.5 } }],
      add: [{ ...original, id: "b", start: 1.5 }],
    });
    expect(splitNotePatch({ ...original, instrument: "drums" }, 1.5)).toEqual({});
  });

  it("changes valid note velocities without changing the note's track or timing", () => {
    const original = note("a", 1, 2, { trackId: "track-a", velocity: 100 });
    expect(setVelocityPatch([original], new Set(["a"]), 73)).toEqual({
      update: [{ before: original, after: { ...original, velocity: 73 } }],
    });
    expect(setVelocityPatch([original], new Set(["a"]), 128)).toEqual({});
  });
});
