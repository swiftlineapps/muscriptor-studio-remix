import { useMemo, useState } from "react";
import { SoundBankLoader } from "spessasynth_core";
import type { CustomInstrument, ProjectDoc, SoundFontReference } from "../api";
import { saveSoundFont } from "../soundfonts";
import { Button, Modal, Select } from "./ui";

type Preset = {
  name: string;
  bankMSB: number;
  bankLSB: number;
  program: number;
};

export function CustomInstrumentDialog(props: {
  doc: ProjectDoc;
  onAdd: (instrument: CustomInstrument, soundfont: SoundFontReference) => void;
  onClose: () => void;
}) {
  const { doc, onAdd, onClose } = props;
  const [file, setFile] = useState<File | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetIndex, setPresetIndex] = useState("");
  const [name, setName] = useState("");
  const [fallback, setFallback] = useState(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const presetOptions = useMemo(
    () => presets.map((preset, index) => ({
      value: String(index),
      label: `${preset.name} — bank ${preset.bankMSB}:${preset.bankLSB}, program ${preset.program}`,
    })),
    [presets],
  );

  async function inspect(selected: File | null) {
    setFile(selected);
    setPresets([]);
    setPresetIndex("");
    setError(null);
    if (!selected) return;
    if (!/\.(sf2|sf3)$/i.test(selected.name)) {
      setError("Choose an SF2 or SF3 SoundFont file.");
      return;
    }
    try {
      const bank = SoundBankLoader.fromArrayBuffer(await selected.arrayBuffer());
      const available = bank.presets
        .filter((preset) => !preset.isDrum)
        .map(({ name: presetName, bankMSB, bankLSB, program }) => ({
          name: presetName,
          bankMSB,
          bankLSB,
          program,
        }));
      if (available.length === 0) throw new Error("This SoundFont has no pitched presets.");
      setPresets(available);
      setPresetIndex("0");
      setName(selected.name.replace(/\.(sf2|sf3)$/i, ""));
    } catch (e) {
      setError(`Could not read this SoundFont: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function add() {
    if (!file || presetIndex === "") return;
    const bankOffset = Math.max(1, ...(doc.soundfonts ?? []).map((font) => font.bankOffset + 1));
    if (bankOffset > 127) {
      setError("This project has used all SoundFont bank offsets. Remove an unused SoundFont before importing another.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const reference = await saveSoundFont(file);
      const preset = presets[Number(presetIndex)];
      const instrument: CustomInstrument = {
        id: crypto.randomUUID(),
        name: name.trim() || preset.name,
        soundfontId: reference.id,
        bankMSB: preset.bankMSB,
        bankLSB: preset.bankLSB,
        program: preset.program,
        gmFallbackProgram: fallback,
        clef: "treble",
        tuning: null,
        alternativeTunings: [],
        fretCount: null,
        rangeLow: null,
        rangeHigh: null,
      };
      onAdd(instrument, { ...reference, bankOffset });
    } catch (e) {
      setError(`Could not save this SoundFont in browser storage: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add a playback instrument" onClose={onClose}>
      <p className="mb-3 text-[13px] text-muted">
        Imported SoundFonts are stored in this browser, not sent to the transcription service.
        The selected GM program is used by standard MIDI players and if the SoundFont is unavailable.
      </p>
      <label className="mb-3 block text-[13px] font-medium text-content">
        SoundFont file
        <input
          type="file"
          accept=".sf2,.sf3,audio/x-soundfont"
          aria-label="SoundFont file"
          onChange={(event) => void inspect(event.target.files?.[0] ?? null)}
          className="mt-1 block w-full text-[13px] text-muted file:mr-2 file:rounded-control file:border-0 file:bg-raised file:px-3 file:py-1.5 file:text-content"
        />
      </label>
      {presets.length > 0 && (
        <>
          <label className="mb-3 block text-[13px] font-medium text-content">
            Instrument name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-1 h-8 w-full rounded-control border border-line-strong bg-ink px-2.5 text-[13px] text-content"
            />
          </label>
          <Select
            label="SoundFont preset"
            value={presetIndex}
            options={presetOptions}
            onChange={setPresetIndex}
          />
          <label className="block text-[13px] font-medium text-content">
            General MIDI fallback program (0–127)
            <input
              type="number"
              min={0}
              max={127}
              value={fallback}
              onChange={(event) => setFallback(Number(event.target.value))}
              className="mt-1 h-8 w-full rounded-control border border-line-strong bg-ink px-2.5 text-[13px] text-content"
            />
          </label>
        </>
      )}
      {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="quiet" onClick={onClose}>Cancel</Button>
        <Button
          disabled={busy || !file || presetIndex === "" || !Number.isInteger(fallback) || fallback < 0 || fallback > 127}
          onClick={() => void add()}
        >
          {busy ? "Saving locally…" : "Add instrument"}
        </Button>
      </div>
    </Modal>
  );
}
