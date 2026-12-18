export function importedAudioGain(
  midiAmount: number,
  sourceVolume: number,
  stereo: boolean,
  sourceChannels: number,
): number {
  const volume = Math.max(0, Math.min(1, sourceVolume));
  if (stereo) return volume * (sourceChannels === 1 ? 1 : 0.5);
  const midiLevel = Math.max(0, Math.min(1, midiAmount));
  return volume * (1 - midiLevel);
}
