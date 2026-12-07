import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLEANUP, NO_OVERRIDES, exportMidi } from "./export";

afterEach(() => vi.unstubAllGlobals());

describe("MIDI export", () => {
  it("sends independent track volumes without changing note data", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array()));
    vi.stubGlobal("fetch", fetcher);
    const notes = [
      { instrument: "acoustic_guitar", pitch: 50, start: 0, end: 1, volume: 39 },
      { instrument: "acoustic_guitar#2", pitch: 62, start: 1, end: 2, volume: 104 },
    ];

    await exportMidi(notes, null, NO_OVERRIDES, DEFAULT_CLEANUP);

    const request = fetcher.mock.calls[0][1]!;
    const body = JSON.parse(String(request.body));
    expect(body.notes).toEqual(notes);
  });
});
