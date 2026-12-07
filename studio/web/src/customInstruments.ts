import type { CustomInstrument, ProjectTrack, SoundFontReference, Tuning } from "./api";

export const UKULELE_ID = "builtin-ukulele";
export const CUSTOM_INSTRUMENT_TARGET = "custom:";
export const CUSTOM_TRACK_BASE = "acoustic_guitar";

export const UKULELE: CustomInstrument = {
  id: UKULELE_ID,
  name: "Ukulele",
  soundfontId: null,
  bankMSB: 0,
  bankLSB: 0,
  program: 24,
  gmFallbackProgram: 24,
  clef: "treble",
  tuning: "ukulele",
  alternativeTunings: ["ukulele_low_g"],
  fretCount: 15,
  rangeLow: 60,
  rangeHigh: 84,
};

export function withBuiltinInstruments(instruments: CustomInstrument[] = []): CustomInstrument[] {
  return instruments.some((instrument) => instrument.id === UKULELE_ID)
    ? instruments
    : [UKULELE, ...instruments];
}

export function customInstrumentTarget(id: string): string {
  return `${CUSTOM_INSTRUMENT_TARGET}${id}`;
}

export function customInstrumentIdFromTarget(target: string): string | null {
  return target.startsWith(CUSTOM_INSTRUMENT_TARGET)
    ? target.slice(CUSTOM_INSTRUMENT_TARGET.length)
    : null;
}

export function customTrackInstrument(id: string): string {
  return `${CUSTOM_TRACK_BASE}#custom-${id.replace(/[^a-zA-Z0-9-]/g, "")}`;
}

export function customInstrumentForTrack(
  track: ProjectTrack | undefined,
  instruments: CustomInstrument[],
): CustomInstrument | undefined {
  return track?.customInstrumentId
    ? instruments.find((instrument) => instrument.id === track.customInstrumentId)
    : undefined;
}

export function soundfontForInstrument(
  instrument: CustomInstrument,
  soundfonts: SoundFontReference[],
): SoundFontReference | undefined {
  return instrument.soundfontId
    ? soundfonts.find((soundfont) => soundfont.id === instrument.soundfontId)
    : undefined;
}

export function defaultTuning(instrument: CustomInstrument): Tuning | null {
  return instrument.tuning;
}

export function playbackPreset(
  instrument: CustomInstrument & { bankOffset: number },
  soundfontAvailable: boolean,
) {
  if (!soundfontAvailable || !instrument.soundfontId) {
    return { bankMSB: 0, bankLSB: 0, program: instrument.gmFallbackProgram, custom: false };
  }
  return {
    bankMSB: Math.min(127, instrument.bankMSB + instrument.bankOffset),
    bankLSB: instrument.bankLSB,
    program: instrument.program,
    custom: true,
  };
}
