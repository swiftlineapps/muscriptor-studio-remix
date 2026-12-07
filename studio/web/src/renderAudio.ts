import { BasicMIDI, MIDIControllers, MIDIMessage } from "spessasynth_core";
import { audioBufferToWav, WorkletSynthesizer } from "spessasynth_lib";
import workletUrl from "spessasynth_lib/dist/spessasynth_processor.min.js?url";
import { loadSoundFont } from "./soundfonts";

const RATE = 44100;
/** Room for the last notes to ring out. */
const TAIL_SECONDS = 3;

export type OfflineCustomPreset = {
  trackName: string;
  soundfontId: string | null;
  bankMSB: number;
  bankLSB: number;
  program: number;
  bankOffset: number;
};

/** Re-route imported custom tracks to their stored SoundFont presets for rendering. */
export function routeOfflinePresets(
  sequence: BasicMIDI,
  presets: OfflineCustomPreset[],
  availableSoundfonts: ReadonlySet<string>,
) {
  for (const track of sequence.tracks) {
    const nameEvent = track.events.find((event) => event.statusByte === 3);
    const trackName = nameEvent ? new TextDecoder().decode(nameEvent.data) : track.name;
    const preset = presets.find((candidate) =>
      candidate.trackName === trackName &&
      candidate.soundfontId !== null &&
      availableSoundfonts.has(candidate.soundfontId),
    );
    if (!preset) continue;
    for (const channel of track.channels) {
      track.pushEvent(MIDIMessage.controllerChange(0, channel, MIDIControllers.bankSelect, Math.min(127, preset.bankMSB + preset.bankOffset)));
      track.pushEvent(MIDIMessage.controllerChange(0, channel, MIDIControllers.bankSelectLSB, preset.bankLSB));
      track.pushEvent(MIDIMessage.programChange(0, channel, preset.program));
    }
  }
  sequence.flush(true);
}

/**
 * A WAV of `midi`, rendered in the browser with the same synthesizer and
 * soundfont as playback, so it sounds like what the user hears and needs no
 * other program.
 */
export async function renderAudio(
  midi: Blob,
  customPresets: OfflineCustomPreset[] = [],
): Promise<Blob> {
  const [midiBytes, soundBankBuffer] = await Promise.all([
    midi.arrayBuffer(),
    fetch("/soundfonts/MuseScore_General.sf3").then((resp) => {
      if (!resp.ok) throw new Error("The soundfont isn't available, so audio can't be rendered.");
      return resp.arrayBuffer();
    }),
  ]);
  const sequence = BasicMIDI.fromArrayBuffer(midiBytes);
  const customSoundfonts = new Map<string, ArrayBuffer>();
  const ids = [...new Set(customPresets.flatMap((preset) =>
    preset.soundfontId ? [preset.soundfontId] : [],
  ))];
  await Promise.all(ids.map(async (id) => {
    try {
      customSoundfonts.set(id, await loadSoundFont(id));
    } catch {
      // Missing browser-local SoundFonts use the already-exported GM fallback.
    }
  }));
  routeOfflinePresets(sequence, customPresets, new Set(customSoundfonts.keys()));
  const context = new OfflineAudioContext({
    numberOfChannels: 2,
    sampleRate: RATE,
    length: Math.ceil((sequence.duration + TAIL_SECONDS) * RATE),
  });
  await context.audioWorklet.addModule(workletUrl);
  const synth = new WorkletSynthesizer(context);
  synth.connect(context.destination);
  await synth.startOfflineRender({
    midiSequence: sequence,
    loopCount: 0,
    soundBankList: [
      { bankOffset: 0, soundBankBuffer },
      ...customPresets.flatMap((preset) => {
        const buffer = preset.soundfontId ? customSoundfonts.get(preset.soundfontId) : undefined;
        return buffer ? [{ bankOffset: preset.bankOffset, soundBankBuffer: buffer.slice(0) }] : [];
      }).filter((entry, index, entries) =>
        entries.findIndex((other) => other.bankOffset === entry.bankOffset) === index,
      ),
    ],
  });
  const rendered = await context.startRendering();
  synth.destroy();
  return audioBufferToWav(rendered);
}
