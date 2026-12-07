import type {
  CustomInstrument,
  ProjectDoc,
  ProjectNote,
  ProjectTrack,
  SoundFontReference,
} from "../api";
import { trackIdOf } from "./tracks";

export type NativeTrackFile = {
  format: "muscriptor-track";
  version: 1;
  source: {
    tempo_bpm: number | null;
    beat_grid: ProjectDoc["beat_grid"];
    meter: number | null;
    key: ProjectDoc["key"];
    tempo_map?: ProjectDoc["tempo_map"];
    time_signatures?: ProjectDoc["time_signatures"];
    key_signatures?: ProjectDoc["key_signatures"];
  };
  tracks: ProjectTrack[];
  notes: ProjectNote[];
  customInstruments: CustomInstrument[];
  soundfonts: SoundFontReference[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createTrackFile(
  doc: ProjectDoc,
  trackIds: Set<string>,
  selectedNoteIds?: Set<string>,
): NativeTrackFile {
  const tracks = (doc.tracks ?? []).filter((track) => trackIds.has(track.id));
  const notes = doc.notes.filter((note) =>
    trackIds.has(trackIdOf(note)) &&
    (!selectedNoteIds || selectedNoteIds.has(note.id)),
  );
  const customIds = new Set(
    tracks.flatMap((track) => track.customInstrumentId ? [track.customInstrumentId] : []),
  );
  const customInstruments = (doc.customInstruments ?? []).filter((item) => customIds.has(item.id));
  const soundfontIds = new Set(
    customInstruments.flatMap((item) => item.soundfontId ? [item.soundfontId] : []),
  );
  return {
    format: "muscriptor-track",
    version: 1,
    source: {
      tempo_bpm: doc.beat_grid?.bpm ?? null,
      beat_grid: doc.beat_grid,
      meter: doc.meter ?? doc.beat_grid?.beats_per_bar ?? null,
      key: doc.key ?? null,
      tempo_map: doc.tempo_map,
      time_signatures: doc.time_signatures,
      key_signatures: doc.key_signatures,
    },
    tracks,
    notes,
    customInstruments,
    soundfonts: (doc.soundfonts ?? []).filter((item) => soundfontIds.has(item.id)),
  };
}

export function parseTrackFile(value: unknown): NativeTrackFile {
  if (!isRecord(value) || value.format !== "muscriptor-track" || value.version !== 1) {
    throw new Error("This is not a supported MuScriptor track file.");
  }
  if (
    !isRecord(value.source) ||
    !Array.isArray(value.tracks) ||
    !Array.isArray(value.notes) ||
    !Array.isArray(value.customInstruments) ||
    !Array.isArray(value.soundfonts) ||
    value.tracks.length > 512 ||
    value.notes.length > 1_000_000
  ) {
    throw new Error("The track file has invalid or excessive project data.");
  }
  const tracks = value.tracks as ProjectTrack[];
  const notes = value.notes as ProjectNote[];
  const numeric = (input: unknown): input is number =>
    typeof input === "number" && Number.isFinite(input);
  const validGrid = (grid: unknown): boolean => {
    if (grid === null) return true;
    if (!isRecord(grid)) return false;
    const meter = grid.beats_per_bar;
    const beats = grid.beats;
    return numeric(grid.bpm) &&
      grid.bpm > 0 &&
      numeric(grid.first_downbeat) &&
      numeric(grid.onset_delay) &&
      (meter === null || meter === undefined || (numeric(meter) && meter > 0)) &&
      (beats === null || beats === undefined ||
        (Array.isArray(beats) &&
          beats.every(numeric) &&
          beats.every((beat, index) => index === 0 || beat > beats[index - 1])));
  };
  if (
    !validGrid(value.source.beat_grid) ||
    (value.source.tempo_bpm !== null && value.source.tempo_bpm !== undefined &&
      (!numeric(value.source.tempo_bpm) || value.source.tempo_bpm <= 0)) ||
    (value.source.meter !== null && value.source.meter !== undefined &&
      (!numeric(value.source.meter) || value.source.meter <= 0)) ||
    new Set(tracks.map((track) => track?.id)).size !== tracks.length ||
    tracks.some((track) =>
      !track ||
      typeof track.id !== "string" ||
      typeof track.name !== "string" ||
      typeof track.instrument !== "string" ||
      !numeric(track.volume) ||
      track.volume < 0 ||
      track.volume > 127 ||
      (track.maxPolyphony !== undefined &&
        track.maxPolyphony !== null &&
        (!Number.isInteger(track.maxPolyphony) || track.maxPolyphony < 1 || track.maxPolyphony > 64)) ||
      (track.muted !== undefined && typeof track.muted !== "boolean") ||
      (track.customInstrumentId !== undefined && typeof track.customInstrumentId !== "string")
    ) ||
    notes.some((note) =>
      !note ||
      typeof note.id !== "string" ||
      typeof note.instrument !== "string" ||
      !Number.isInteger(note.pitch) ||
      note.pitch < 0 ||
      note.pitch > 127 ||
      !numeric(note.start) ||
      !numeric(note.end) ||
      note.end <= note.start ||
      (note.velocity !== undefined && (!Number.isInteger(note.velocity) || note.velocity < 0 || note.velocity > 127))
    ) ||
    value.customInstruments.some((instrument) =>
      !isRecord(instrument) ||
      typeof instrument.id !== "string" ||
      typeof instrument.name !== "string" ||
      (instrument.soundfontId !== null && instrument.soundfontId !== undefined && typeof instrument.soundfontId !== "string") ||
      !numeric(instrument.program) ||
      !Number.isInteger(instrument.program) ||
      instrument.program < 0 ||
      instrument.program > 127 ||
      !numeric(instrument.gmFallbackProgram) ||
      !Number.isInteger(instrument.gmFallbackProgram) ||
      instrument.gmFallbackProgram < 0 ||
      instrument.gmFallbackProgram > 127
    ) ||
    value.soundfonts.some((soundfont) =>
      !isRecord(soundfont) ||
      typeof soundfont.id !== "string" ||
      typeof soundfont.name !== "string" ||
      !Number.isInteger(soundfont.bankOffset)
    )
  ) {
    throw new Error("The track file contains invalid tracks or notes.");
  }
  return value as unknown as NativeTrackFile;
}

export function beatAt(seconds: number, grid: ProjectDoc["beat_grid"]): number {
  if (!grid) return seconds * 2;
  const time = seconds - grid.onset_delay;
  if (!grid.beats?.length) return (time - grid.first_downbeat) * grid.bpm / 60;
  const beats = grid.beats;
  const indexAt = (at: number) => {
    if (at <= beats[0]) {
      const interval = beats[1] !== undefined ? beats[1] - beats[0] : 60 / grid.bpm;
      return (at - beats[0]) / interval;
    }
    const last = beats.length - 1;
    if (at >= beats[last]) {
      const interval = last > 0 ? beats[last] - beats[last - 1] : 60 / grid.bpm;
      return last + (at - beats[last]) / interval;
    }
    const index = beats.findIndex((beat, i) => i < last && at >= beat && at <= beats[i + 1]);
    return index + (at - beats[index]) / (beats[index + 1] - beats[index]);
  };
  return indexAt(time) - indexAt(grid.first_downbeat);
}

export function timeAtBeat(beat: number, grid: ProjectDoc["beat_grid"]): number {
  if (!grid) return beat * 0.5;
  const beats = grid.beats;
  if (!beats?.length) return grid.first_downbeat + beat * 60 / grid.bpm + grid.onset_delay;
  const downbeatIndex = (() => {
    if (grid.first_downbeat <= beats[0]) {
      const interval = beats[1] !== undefined ? beats[1] - beats[0] : 60 / grid.bpm;
      return (grid.first_downbeat - beats[0]) / interval;
    }
    const last = beats.length - 1;
    if (grid.first_downbeat >= beats[last]) {
      const interval = last > 0 ? beats[last] - beats[last - 1] : 60 / grid.bpm;
      return last + (grid.first_downbeat - beats[last]) / interval;
    }
    const index = beats.findIndex((item, i) => i < last && grid.first_downbeat >= item && grid.first_downbeat <= beats[i + 1]);
    return index + (grid.first_downbeat - beats[index]) / (beats[index + 1] - beats[index]);
  })();
  const index = beat + downbeatIndex;
  const last = beats.length - 1;
  if (index <= 0) {
    const interval = beats[1] !== undefined ? beats[1] - beats[0] : 60 / grid.bpm;
    return beats[0] + index * interval + grid.onset_delay;
  }
  if (index >= last) {
    const interval = last > 0 ? beats[last] - beats[last - 1] : 60 / grid.bpm;
    return beats[last] + (index - last) * interval + grid.onset_delay;
  }
  const whole = Math.floor(index);
  return beats[whole] + (index - whole) * (beats[whole + 1] - beats[whole]) + grid.onset_delay;
}

export type TrackImportOptions = {
  placement: "original" | "cursor" | "measure" | "end";
  alignment: "tempo" | "elapsed";
  measure: number;
  cursorSeconds: number;
  transpose: number;
  destinationGrid: ProjectDoc["beat_grid"];
  destinationMeter: number | null;
  destinationEndSeconds: number;
  existingCustomInstruments: CustomInstrument[];
  existingSoundfonts: SoundFontReference[];
};

export function prepareTrackImport(
  file: NativeTrackFile,
  options: TrackImportOptions,
  existingTracks: ProjectTrack[],
): { tracks: ProjectTrack[]; notes: ProjectNote[]; customInstruments: CustomInstrument[]; soundfonts: SoundFontReference[] } {
  const selectedIds = new Set(file.tracks.map((track) => track.id));
  const notes = file.notes.filter((note) => selectedIds.has(trackIdOf(note)));
  const lowest = notes.reduce((value, note) => Math.min(value, note.start), Infinity);
  const sourceGrid = file.source.beat_grid;
  const targetGrid = options.destinationGrid;
  const targetMeter = options.destinationMeter ?? targetGrid?.beats_per_bar ?? 4;
  const targetBeat = options.placement === "measure"
    ? (Math.max(1, options.measure) - 1) * targetMeter
    : options.placement === "cursor"
      ? beatAt(options.cursorSeconds, targetGrid)
      : options.placement === "end"
        ? beatAt(options.destinationEndSeconds, targetGrid)
        : 0;
  const endBeat = options.placement === "end"
    ? Math.ceil(Math.max(0, targetBeat) / targetMeter) * targetMeter
    : targetBeat;
  const sourceOrigin = Number.isFinite(lowest) ? lowest : 0;
  const destinationOrigin = options.placement === "cursor"
    ? options.cursorSeconds
    : options.placement === "measure"
      ? timeAtBeat(targetBeat, targetGrid)
      : options.placement === "end"
        ? timeAtBeat(endBeat, targetGrid)
        : 0;

  const customIdMap = new Map<string, string>();
  const soundfontIdMap = new Map<string, string>();
  const soundfonts = file.soundfonts.map((soundfont) => {
    const conflicting = options.existingSoundfonts.some(
      (item) => item.id === soundfont.id && item.name !== soundfont.name,
    );
    const id = conflicting ? crypto.randomUUID() : soundfont.id;
    soundfontIdMap.set(soundfont.id, id);
    return { ...soundfont, id };
  });
  const customInstruments = file.customInstruments.map((instrument) => {
    const remapped = {
      ...instrument,
      soundfontId: instrument.soundfontId ? soundfontIdMap.get(instrument.soundfontId) ?? null : null,
    };
    const same = options.existingCustomInstruments.find((item) => item.id === instrument.id);
    const unchanged = same &&
      same.name === remapped.name &&
      same.soundfontId === remapped.soundfontId &&
      same.bankMSB === remapped.bankMSB &&
      same.bankLSB === remapped.bankLSB &&
      same.program === remapped.program &&
      same.gmFallbackProgram === remapped.gmFallbackProgram;
    const id = unchanged ? instrument.id : same ? crypto.randomUUID() : instrument.id;
    customIdMap.set(instrument.id, id);
    return {
      ...remapped,
      id,
    };
  });
  const tracks = file.tracks.map((track) => {
    const id = crypto.randomUUID();
    const duplicates = existingTracks.filter((item) => item.name === track.name).length;
    return {
      ...track,
      id,
      instrument: `${track.instrument}#import-${id.replaceAll("-", "").slice(0, 10)}`,
      name: duplicates ? `${track.name} (import ${duplicates + 1})` : track.name,
      customInstrumentId: track.customInstrumentId
        ? customIdMap.get(track.customInstrumentId)
        : undefined,
    };
  });
  const trackIds = new Map(file.tracks.map((track, i) => [track.id, tracks[i].id]));
  const bpm = targetGrid?.bpm ?? 120;
  const destinationSecondsPerBeat = 60 / bpm;
  const elapsedOffset = options.placement === "original"
    ? 0
    : destinationOrigin - (Number.isFinite(lowest) ? lowest : 0);
  const sourceBeatOrigin = options.placement === "original"
    ? 0
    : beatAt(sourceOrigin, sourceGrid);
  const beatOrigin = options.placement === "original" ? 0 : endBeat;
  const importedNotes = notes.map((note) => {
    if (note.pitch + options.transpose < 0 || note.pitch + options.transpose > 127) {
      throw new Error(`Transpose would move a note outside the MIDI pitch range (0–127).`);
    }
    let start: number;
    let end: number;
    if (options.alignment === "elapsed") {
      start = note.start + elapsedOffset;
      end = note.end + elapsedOffset;
    } else {
      const sourceStartBeat = beatAt(note.start, sourceGrid);
      const sourceEndBeat = beatAt(note.end, sourceGrid);
      const startBeat = sourceStartBeat - sourceBeatOrigin + beatOrigin;
      const endBeat = sourceEndBeat - sourceBeatOrigin + beatOrigin;
      start = timeAtBeat(startBeat, targetGrid);
      end = timeAtBeat(endBeat, targetGrid);
      if (!targetGrid) {
        start = startBeat * destinationSecondsPerBeat;
        end = endBeat * destinationSecondsPerBeat;
      }
    }
    const originalTrack = file.tracks.find((track) => track.id === trackIdOf(note));
    const mappedTrackId = trackIds.get(trackIdOf(note));
    return {
      ...note,
      id: crypto.randomUUID(),
      trackId: mappedTrackId,
      instrument: tracks.find((track) => track.id === mappedTrackId)?.instrument ?? originalTrack?.instrument ?? note.instrument,
      pitch: note.pitch + options.transpose,
      start,
      end,
    };
  });
  return { tracks, notes: importedNotes, customInstruments, soundfonts };
}
