import { describe, expect, it } from "vitest";
import type { ProjectNote } from "../api";
import { changeInstrument, independentInstrument, instrumentTargets, movedFlag, restoredFlag } from "./changeInstrument";
import { NoteStore } from "./noteStore";

const note = (id: string, instrument: string, pitch = 60): ProjectNote => ({
  id,
  instrument,
  pitch,
  start: 1,
  end: 2,
});

describe("changeInstrument", () => {
  const notes = [note("a", "string_ensemble"), note("b", "string_ensemble", 64), note("c", "flutes")];

  it("moves every note of the track, keeping ids, pitches and times", () => {
    const store = new NoteStore(notes);
    store.apply(changeInstrument(store.notes, "string_ensemble", "violin"));
    expect(store.get("a")).toEqual({ ...notes[0], instrument: "violin" });
    expect(store.get("b")).toEqual({ ...notes[1], instrument: "violin" });
    expect(store.get("c")).toBe(notes[2]);
  });

  it("changes notes to an independent instrument identity and undoes in one step", () => {
    const store = new NoteStore(notes);
    store.apply(changeInstrument(store.notes, "string_ensemble", "flutes#2"));
    expect(store.notes.filter((n) => n.instrument === "flutes#2")).toHaveLength(2);
    expect(store.notes.find((n) => n.id === "c")?.instrument).toBe("flutes");
    store.undo();
    expect(store.notes.filter((n) => n.instrument === "string_ensemble")).toHaveLength(2);
    expect(store.canUndo).toBe(false);
  });

  it("keeps drums apart from pitched instruments", () => {
    const withDrums = [...notes, note("d", "drums", 36)];
    expect(changeInstrument(withDrums, "drums", "acoustic_piano")).toEqual({});
    expect(changeInstrument(withDrums, "flutes", "drums")).toEqual({});
    expect(changeInstrument(withDrums, "flutes", "flutes")).toEqual({});
  });
});

describe("instrumentTargets", () => {
  it("offers every pitched instrument but the track's own", () => {
    expect(instrumentTargets(["acoustic_piano", "flutes", "drums", "violin"], "flutes")).toEqual([
      "acoustic_piano",
      "violin",
    ]);
  });
});

describe("independentInstrument", () => {
  it("uses the requested instrument when unoccupied and numbers it when occupied", () => {
    const tracks = [
      { id: "cello", name: "Cello", instrument: "cello", volume: 127 },
      { id: "violin", name: "Violin", instrument: "violin", volume: 127 },
    ];
    expect(independentInstrument("flutes", tracks, "cello")).toBe("flutes");
    expect(independentInstrument("violin", tracks, "cello")).toBe("violin#2");
  });

  it("does not treat the source track as an occupied destination", () => {
    const track = { id: "violin", name: "Violin", instrument: "violin", volume: 127 };
    expect(independentInstrument("violin", [track], track.id)).toBe("violin");
  });
});

describe("restoredFlag", () => {
  it("puts a renamed track's state back", () => {
    expect(restoredFlag(new Set(["violin", "drums"]), "flutes", "violin", true)).toEqual(new Set(["flutes", "drums"]));
    const unchanged = new Set(["drums"]);
    expect(restoredFlag(unchanged, "flutes", "violin", false)).toBe(unchanged);
  });
});

describe("a patch's effect", () => {
  it("runs on undo and redo, not on apply", () => {
    const calls: string[] = [];
    const store = new NoteStore([note("a", "flutes")]);
    store.apply({
      ...changeInstrument(store.notes, "flutes", "violin"),
      effect: { undo: () => calls.push("undo"), redo: () => calls.push("redo") },
    });
    expect(calls).toEqual([]);
    store.undo();
    store.redo();
    expect(calls).toEqual(["undo", "redo"]);
  });
});

describe("movedFlag", () => {
  it("carries a renamed track's mute or solo to its new name", () => {
    expect(movedFlag(new Set(["flutes"]), "flutes", "violin")).toEqual(new Set(["violin"]));
    const other = new Set(["drums"]);
    expect(movedFlag(other, "flutes", "violin")).toBe(other);
  });
});
