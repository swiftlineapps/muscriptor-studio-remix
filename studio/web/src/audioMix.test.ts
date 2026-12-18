import { describe, expect, it } from "vitest";
import { importedAudioGain } from "./audioMix";

describe("importedAudioGain", () => {
  it("scales recording playback independently of the MIDI balance", () => {
    expect(importedAudioGain(0.75, 0.4, false, 2)).toBeCloseTo(0.1);
    expect(importedAudioGain(0, 0.4, false, 2)).toBeCloseTo(0.4);
  });

  it("keeps the source level control active in stereo split mode", () => {
    expect(importedAudioGain(0.75, 0.4, true, 1)).toBeCloseTo(0.4);
    expect(importedAudioGain(0.75, 0.4, true, 2)).toBeCloseTo(0.2);
  });
});
