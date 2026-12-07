import type { ProjectDoc, ProjectTrack, Tuning } from "../api";
import { baseInstrument } from "../instruments";

export type StringTuning = {
  tuning: Tuning;
  capo: number;
  fretCount: number;
};

export function stringTuningForTrack(
  track: ProjectTrack,
  doc: ProjectDoc,
): StringTuning | null {
  const custom = doc.customInstruments?.find((item) => item.id === track.customInstrumentId);
  const projectChoice = doc.fretboard?.tab === track.instrument ? doc.fretboard : null;
  const base = baseInstrument(track.instrument);
  const tuning = projectChoice?.tuning
    ?? custom?.tuning
    ?? (["acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar"].includes(base)
      ? "guitar"
      : ["acoustic_bass", "electric_bass", "contrabass"].includes(base)
        ? "bass"
        : null);
  if (!tuning) return null;
  return {
    tuning,
    capo: projectChoice?.capo ?? 0,
    fretCount: projectChoice?.fret_count ?? custom?.fretCount ?? 15,
  };
}
