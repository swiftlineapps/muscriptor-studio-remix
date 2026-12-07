import { useState } from "react";
import {
  api,
  type ChosenKey,
  type ImportedMusicXmlPart,
  type MusicXmlImportResult,
  type ProjectDoc,
} from "../api";
import { parseTrackFile, type NativeTrackFile } from "../editor/trackFile";
import type { MusicXmlImportSettings } from "../editor/musicXmlImport";
import { Button, Checkbox, Modal } from "./ui";

type Placement = MusicXmlImportSettings["placement"];
type Alignment = MusicXmlImportSettings["alignment"];

export function MusicXmlImportDialog(props: {
  onClose: () => void;
  currentMeter: number | null;
  currentKey: ChosenKey | null;
  cursorSeconds: number;
  destinationEndSeconds: number;
  destinationGrid: ProjectDoc["beat_grid"];
  onImport: (
    parts: ImportedMusicXmlPart[],
    settings: MusicXmlImportSettings,
    embedded: NativeTrackFile | null,
  ) => void;
}) {
  const {
    onClose,
    currentMeter,
    currentKey,
    cursorSeconds,
    destinationEndSeconds,
    destinationGrid,
    onImport,
  } = props;
  const [parsed, setParsed] = useState<MusicXmlImportResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [placement, setPlacement] = useState<Placement>("end");
  const [alignment, setAlignment] = useState<Alignment>("tempo");
  const [measure, setMeasure] = useState(1);
  const [transpose, setTranspose] = useState(0);
  const [partSettings, setPartSettings] = useState<Record<string, { name: string; program: number }>>({});
  const [embedded, setEmbedded] = useState<NativeTrackFile | null>(null);
  const [useEmbedded, setUseEmbedded] = useState(true);
  const [extensionWarning, setExtensionWarning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function read(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    setParsed(null);
    setEmbedded(null);
    setExtensionWarning(false);
    try {
      const result = await api.importMusicXml(file);
      setParsed(result);
      setSelected(new Set(result.parts.map((part) => part.id)));
      if (result.muscriptor_metadata) {
        try {
          setEmbedded(parseTrackFile(result.muscriptor_metadata));
        } catch {
          setExtensionWarning(true);
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function partSetting(part: ImportedMusicXmlPart) {
    return partSettings[part.id] ?? { name: part.name, program: part.program };
  }

  function updatePart(part: ImportedMusicXmlPart, update: Partial<{ name: string; program: number }>) {
    setPartSettings((current) => ({
      ...current,
      [part.id]: { ...partSetting(part), ...update },
    }));
  }

  const chosenParts = parsed?.parts.filter((part) => selected.has(part.id)) ?? [];
  const sourceSignature = parsed?.time_signature;
  const meterMismatch = sourceSignature &&
    (sourceSignature.beat_type !== 4 || parsed.beats_per_bar !== (currentMeter ?? 4));
  const keyMismatch = parsed?.key && currentKey &&
    (parsed.key.tonic !== currentKey.tonic || parsed.key.mode !== currentKey.mode);

  return (
    <Modal title="Import MusicXML" subtitle="Import selected notation parts as independent editable tracks." onClose={onClose}>
      <label className="flex flex-col gap-2 text-[13px] text-content">
        MusicXML or compressed MXL
        <input
          type="file"
          accept=".musicxml,.xml,.mxl,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml"
          disabled={busy}
          onChange={(event) => void read(event.target.files?.[0])}
          className="text-[13px] text-muted file:mr-3 file:rounded-control file:border-0 file:bg-raised file:px-3 file:py-1.5 file:text-content"
        />
      </label>
      {busy && <p role="status" className="mt-3 text-[13px] text-muted">Reading score…</p>}
      {parsed && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              Placement
              <select
                value={placement}
                onChange={(event) => setPlacement(event.target.value as Placement)}
                className="h-9 rounded-control border border-line-strong bg-ink px-2 text-content"
              >
                <option value="original">Original musical position</option>
                <option value="measure">At measure</option>
                <option value="cursor">At playback cursor</option>
                <option value="end">At end of composition</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              Timing
              <select
                value={alignment}
                onChange={(event) => setAlignment(event.target.value as Alignment)}
                className="h-9 rounded-control border border-line-strong bg-ink px-2 text-content"
              >
                <option value="tempo">Align musical beats to project tempo</option>
                <option value="elapsed">Preserve source elapsed timing</option>
              </select>
            </label>
            {placement === "measure" && (
              <label className="flex flex-col gap-1 text-[12px] text-muted">
                Destination measure
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={measure}
                  onChange={(event) => setMeasure(Math.max(1, Number(event.target.value) || 1))}
                  className="h-9 rounded-control border border-line-strong bg-ink px-2 text-content"
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              Transpose (semitones)
              <input
                type="number"
                min={-48}
                max={48}
                step={1}
                value={transpose}
                onChange={(event) => setTranspose(Math.max(-48, Math.min(48, Number(event.target.value) || 0)))}
                className="h-9 rounded-control border border-line-strong bg-ink px-2 text-content"
              />
            </label>
          </div>
          <div className="mt-4 flex max-h-64 flex-col gap-2 overflow-y-auto">
            {parsed.parts.map((part, index) => {
              const settings = partSetting(part);
              return (
                <div key={`${part.id}-${index}`} className="rounded-control border border-line p-2.5">
                  <Checkbox
                    label={`${part.name} · ${part.notes.length.toLocaleString()} notes${part.drums ? " · percussion" : ""}`}
                    checked={selected.has(part.id)}
                    onChange={(checked) => {
                      const next = new Set(selected);
                      if (checked) next.add(part.id);
                      else next.delete(part.id);
                      setSelected(next);
                    }}
                  />
                  {selected.has(part.id) && (
                    <div className="mt-2 grid grid-cols-[1fr_6rem] gap-2">
                      <input
                        aria-label={`${part.name} destination track name`}
                        value={settings.name}
                        onChange={(event) => updatePart(part, { name: event.target.value })}
                        className="h-8 min-w-0 rounded-control border border-line-strong bg-ink px-2 text-[12px] text-content"
                      />
                      {!part.drums && (
                        <label className="flex items-center gap-1 text-[11px] text-muted">
                          Program
                          <input
                            type="number"
                            aria-label={`${part.name} destination MIDI program`}
                            min={0}
                            max={127}
                            value={settings.program}
                            onChange={(event) => updatePart(part, {
                              program: Math.max(0, Math.min(127, Number(event.target.value) || 0)),
                            })}
                            className="h-8 w-12 rounded-control border border-line-strong bg-ink px-1 text-content"
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {embedded && (
        <label className="mt-3 flex items-start gap-2 text-[12px] text-content">
          <input
            type="checkbox"
            checked={useEmbedded}
            onChange={(event) => setUseEmbedded(event.target.checked)}
            className="mt-0.5 accent-[var(--accent)]"
          />
          Preserve embedded MuScriptor track IDs, velocity, custom instruments and mixer data
        </label>
      )}
      {extensionWarning && (
        <p role="status" className="mt-3 text-[12px] text-warn">
          Embedded MuScriptor data was invalid or unsupported; standard MusicXML notes will be used.
        </p>
      )}
      {parsed && meterMismatch && (
        <p role="status" className="mt-3 text-[12px] text-warn">
          Source meter is {sourceSignature.beats}/{sourceSignature.beat_type}; the destination meter is preserved.
        </p>
      )}
      {parsed && keyMismatch && (
        <p role="status" className="mt-2 text-[12px] text-warn">
          Source and destination key signatures differ; the destination key is preserved.
        </p>
      )}
      {parsed && parsed.tempo_map.length > 1 && alignment === "tempo" && (
        <p role="status" className="mt-2 text-[12px] text-muted">
          Source tempo changes are retained as source metadata; imported notes align to the destination tempo.
        </p>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="quiet" onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          disabled={busy || !parsed || chosenParts.length === 0}
          onClick={() => {
            if (!parsed) return;
            onImport(chosenParts, {
              placement,
              alignment,
              measure,
              cursorSeconds,
              destinationEndSeconds,
              destinationGrid,
              destinationMeter: currentMeter,
              transpose,
              sourceTempoMap: parsed.tempo_map,
              sourceBeatsPerBar: parsed.beats_per_bar,
              sourceKey: parsed.key,
              sourceTimeSignatures: parsed.time_signatures,
              sourceKeySignatures: parsed.key_signatures,
              partSettings: Object.fromEntries(chosenParts.map((part) => [part.id, partSetting(part)])),
            }, useEmbedded ? embedded : null);
          }}
        >
          Import selected parts
        </Button>
      </div>
    </Modal>
  );
}
