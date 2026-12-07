import type {
  ImportedMusicXmlPart,
  ChosenKey,
  MusicXmlTempo,
  ProjectDoc,
  ProjectNote,
  ProjectTrack,
} from "../api";
import { beatAt, timeAtBeat } from "./trackFile";

export type MusicXmlImportSettings = {
  placement: "original" | "cursor" | "measure" | "end";
  alignment: "tempo" | "elapsed";
  measure: number;
  cursorSeconds: number;
  destinationEndSeconds: number;
  destinationGrid: ProjectDoc["beat_grid"];
  destinationMeter: number | null;
  transpose: number;
  sourceTempoMap: MusicXmlTempo[];
  sourceBeatsPerBar: number;
  sourceKey: ChosenKey | null;
  sourceTimeSignatures: Array<{ beat: number; beats: number; beat_type: number }>;
  sourceKeySignatures: Array<{ beat: number; fifths: number; mode: string; tonic: number | null }>;
  partSettings: Record<string, { name: string; program: number }>;
};

export function secondsAtBeat(beat: number, tempoMap: MusicXmlTempo[]): number {
  const changes = [...tempoMap].sort((a, b) => a.beat - b.beat);
  let bpm = changes[0]?.bpm ?? 120;
  let position = 0;
  let elapsed = 0;
  for (const change of changes) {
    if (change.beat <= position) {
      bpm = change.bpm;
      continue;
    }
    if (beat <= change.beat) return elapsed + (beat - position) * 60 / bpm;
    elapsed += (change.beat - position) * 60 / bpm;
    position = change.beat;
    bpm = change.bpm;
  }
  return elapsed + (beat - position) * 60 / bpm;
}

export function musicXmlBeatGrid(
  tempoMap: MusicXmlTempo[],
  beatsPerBar: number,
  endBeat: number,
): NonNullable<ProjectDoc["beat_grid"]> {
  const changes = [...tempoMap].sort((a, b) => a.beat - b.beat);
  const bpm = changes[0]?.bpm ?? 120;
  if (!changes.length || changes[0].beat > 0) changes.unshift({ beat: 0, bpm });
  const finalBeat = Math.min(100_000, Math.max(1, Math.ceil(endBeat)));
  const beats = endBeat <= 100_000
    ? Array.from({ length: finalBeat + 1 }, (_, index) => secondsAtBeat(index, changes))
    : null;
  return {
    bpm,
    beats_per_bar: beatsPerBar,
    first_downbeat: 0,
    onset_delay: 0,
    steady: changes.every((change) => change.bpm === bpm),
    beats,
  };
}

export function prepareMusicXmlImport(
  parts: ImportedMusicXmlPart[],
  settings: MusicXmlImportSettings,
): { tracks: ProjectTrack[]; notes: ProjectNote[] } {
  const firstNoteBeat = parts.reduce(
    (first, part) => part.notes.reduce((lowest, note) => Math.min(lowest, note.start), first),
    Infinity,
  );
  const sourceAnchor = settings.placement === "original" || settings.placement === "measure"
    ? 0
    : Number.isFinite(firstNoteBeat) ? firstNoteBeat : 0;
  const meter = settings.destinationMeter ?? settings.destinationGrid?.beats_per_bar ?? 4;
  let targetBeat = settings.placement === "measure"
    ? (Math.max(1, settings.measure) - 1) * meter
    : settings.placement === "cursor"
      ? beatAt(settings.cursorSeconds, settings.destinationGrid)
      : settings.placement === "end"
        ? beatAt(settings.destinationEndSeconds, settings.destinationGrid)
        : 0;
  if (settings.placement === "end") targetBeat = Math.ceil(Math.max(0, targetBeat) / meter) * meter;
  const targetSeconds = settings.placement === "cursor"
    ? settings.cursorSeconds
    : settings.placement === "end"
      ? timeAtBeat(targetBeat, settings.destinationGrid)
      : settings.placement === "measure"
        ? timeAtBeat(targetBeat, settings.destinationGrid)
        : 0;
  const tracks: ProjectTrack[] = [];
  const notes: ProjectNote[] = [];

  for (const part of parts) {
    const id = crypto.randomUUID();
    const preference = settings.partSettings[part.id];
    const program = Math.max(0, Math.min(127, Math.round(preference?.program ?? part.program)));
    const base = part.drums ? "drums" : `program_${program}`;
    const instrument = `${base}#musicxml-${id.replaceAll("-", "").slice(0, 10)}`;
    tracks.push({
      id,
      name: preference?.name.trim() || part.name,
      instrument,
      volume: 127,
    });
    for (const source of part.notes) {
      const pitch = source.pitch + (part.drums ? 0 : settings.transpose);
      if (pitch < 0 || pitch > 127) {
        throw new Error(`Transpose would move a note in ${part.name} outside the MIDI pitch range (0–127).`);
      }
      const start = settings.alignment === "tempo"
        ? timeAtBeat(targetBeat + source.start - sourceAnchor, settings.destinationGrid)
        : targetSeconds + secondsAtBeat(source.start, settings.sourceTempoMap) -
          secondsAtBeat(sourceAnchor, settings.sourceTempoMap);
      const end = settings.alignment === "tempo"
        ? timeAtBeat(targetBeat + source.end - sourceAnchor, settings.destinationGrid)
        : targetSeconds + secondsAtBeat(source.end, settings.sourceTempoMap) -
          secondsAtBeat(sourceAnchor, settings.sourceTempoMap);
      notes.push({
        id: crypto.randomUUID(),
        trackId: id,
        instrument,
        pitch,
        start,
        end,
        velocity: 100,
      });
    }
  }
  return { tracks, notes };
}

