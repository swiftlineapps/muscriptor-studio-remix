import { describe, expect, it } from "vitest";
import type { ProjectNote, ProjectTrack } from "../api";
import { NoteStore } from "./noteStore";
import { deleteTrackPatch } from "./trackOperations";

const track: ProjectTrack = { id: "track-a", name: "Violin", instrument: "violin", volume: 127 };
const note = (id: string, trackId: string): ProjectNote => ({
  id,
  trackId,
  instrument: trackId === track.id ? track.instrument : "cello",
  pitch: 60,
  start: 1,
  end: 2,
});

describe("deleteTrackPatch", () => {
  it("removes only the selected track and its notes, and restores them on undo", () => {
    const remaining: ProjectTrack = { id: "track-b", name: "Cello", instrument: "cello", volume: 127 };
    const sourceNote = note("a", track.id);
    const otherNote = note("b", remaining.id);
    const store = new NoteStore([sourceNote, otherNote], [track, remaining]);

    store.apply(deleteTrackPatch(store.notes, track));

    expect(store.tracks).toEqual([remaining]);
    expect(store.notes).toEqual([otherNote]);
    store.undo();
    expect(store.tracks).toEqual([remaining, track]);
    expect(store.notes.map((item) => item.id).sort()).toEqual([sourceNote.id, otherNote.id].sort());
  });
});
