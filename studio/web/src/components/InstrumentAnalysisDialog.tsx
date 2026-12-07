import { useEffect, useMemo, useState } from "react";
import {
  api,
  type ProjectDoc,
  type ProjectNote,
  type ProjectTrack,
} from "../api";
import { notesOutOfRange, previewRangeCorrections, type RangeCorrection } from "../editor/instrumentRanges";
import { maxPolyphony, notesExceedingPolyphony } from "../editor/polyphony";
import { separateVoices, type SeparationMode, type SeparationResult } from "../editor/voiceSeparation";
import { stringTuningForTrack } from "../editor/stringTuning";
import { Button, Checkbox, Modal, Select } from "./ui";

const MODES: { value: SeparationMode; label: string }[] = [
  { value: "highest", label: "Extract highest melodic voice" },
  { value: "lowest", label: "Extract lowest melodic voice" },
  { value: "voices", label: "N independent voices" },
  { value: "automatic", label: "Automatic voice count" },
  { value: "melody_harmony", label: "Melody and harmony by pitch" },
  { value: "playable_strings", label: "Playable string-instrument parts" },
];

export function InstrumentAnalysisDialog(props: {
  doc: ProjectDoc;
  notes: ProjectNote[];
  tracks: ProjectTrack[];
  sourceTrack: ProjectTrack;
  onSelectNotes: (ids: Iterable<string>) => void;
  onMaxPolyphonyChange: (trackId: string, value: number | null) => void;
  onApplyCorrections: (corrections: RangeCorrection[]) => boolean;
  onSeparate: (
    result: SeparationResult,
    destination: ProjectTrack,
    name: string,
    preserveBackup: boolean,
  ) => boolean;
  onAudition: (instrument: string, notes: ProjectNote[]) => void;
  onClose: () => void;
}) {
  const {
    doc, notes, tracks, sourceTrack, onSelectNotes, onMaxPolyphonyChange,
    onApplyCorrections, onSeparate, onAudition, onClose,
  } = props;
  const [mode, setMode] = useState<SeparationMode>("automatic");
  const [voiceCount, setVoiceCount] = useState(2);
  const [capacity, setCapacity] = useState("1");
  const [threshold, setThreshold] = useState(60);
  const [destinationId, setDestinationId] = useState(sourceTrack.id);
  const [trackName, setTrackName] = useState(sourceTrack.name);
  const [preserveBackup, setPreserveBackup] = useState(false);
  const [stringReport, setStringReport] = useState<string[] | null>(null);
  const [stringGroups, setStringGroups] = useState<string[][] | null>(null);
  const [stringAmbiguous, setStringAmbiguous] = useState<string[]>([]);
  const [stringError, setStringError] = useState<string | null>(null);
  const [stringBusy, setStringBusy] = useState(false);
  const [correctionPreview, setCorrectionPreview] = useState<RangeCorrection[] | null>(null);

  const sourceNotes = useMemo(
    () => notes.filter((note) => (note.trackId ?? note.instrument) === sourceTrack.id),
    [notes, sourceTrack.id],
  );
  const destination = tracks.find((track) => track.id === destinationId) ?? sourceTrack;
  const destinationTuning = stringTuningForTrack(destination, doc);
  const stringCount = destinationTuning?.tuning.startsWith("ukulele") ? 4
    : destinationTuning?.tuning === "bass" ? 4
      : destinationTuning ? 6 : 0;
  const maxTrackPolyphony = maxPolyphony(sourceTrack, doc.customInstruments ?? []);
  const outside = notesOutOfRange(notes, tracks, sourceTrack.id);
  const excessive = notesExceedingPolyphony(
    notes,
    tracks,
    doc.customInstruments ?? [],
    sourceTrack.id,
  );
  const result = useMemo(
    () => separateVoices(sourceNotes, {
      mode,
      voiceCount,
      maxPolyphonyPerTrack: capacity === "" ? (mode === "playable_strings" ? stringCount : 64) : Number(capacity) || 1,
      pitchThreshold: threshold,
      stringCount,
    }),
    [sourceNotes, mode, voiceCount, capacity, threshold, stringCount],
  );
  const separationResult = useMemo<SeparationResult>(() => {
    const groups = mode === "playable_strings" && stringGroups
      ? stringGroups.map((ids) => ids.flatMap((id) => {
          const note = sourceNotes.find((candidate) => candidate.id === id);
          return note ? [note] : [];
        }))
      : result.groups;
    return {
      ...result,
      groups,
      labels: mode === "playable_strings" && stringGroups
        ? groups.map((_, index) => `Playable part ${index + 1}`)
        : result.labels,
      ambiguousIds: new Set([...result.ambiguousIds, ...stringAmbiguous]),
    };
  }, [mode, stringGroups, stringAmbiguous, sourceNotes, result]);
  const corrections = useMemo(
    () => previewRangeCorrections(sourceNotes, [sourceTrack]),
    [sourceNotes, sourceTrack],
  );
  const hasStringMode = Boolean(destinationTuning);

  useEffect(() => {
    setDestinationId(sourceTrack.id);
    setTrackName(sourceTrack.name);
    setCapacity(sourceTrack.maxPolyphony === null ? "" : "1");
    setStringReport(null);
    setStringGroups(null);
    setStringAmbiguous([]);
    setStringError(null);
    setCorrectionPreview(null);
  }, [sourceTrack.id, sourceTrack.name, sourceTrack.maxPolyphony]);

  useEffect(() => {
    if (mode === "playable_strings" && stringCount > 0) setCapacity(String(stringCount));
  }, [mode, stringCount]);

  useEffect(() => {
    if (mode !== "playable_strings" || !destinationTuning || !result.groups.length) {
      setStringReport(null);
      setStringGroups(null);
      setStringAmbiguous([]);
      setStringError(null);
      return;
    }
    let current = true;
    setStringBusy(true);
    const stringNotes = sourceNotes.map((note) => ({
      id: note.id,
      track_id: sourceTrack.id,
      pitch: note.pitch,
      start: note.start,
      end: note.end,
    }));
    api.separateStrings(
      destinationTuning.tuning,
      destinationTuning.capo,
      destinationTuning.fretCount,
      capacity === "" ? null : Number(capacity) || stringCount,
      stringNotes,
    ).then((report) => {
      if (current) {
        setStringReport(report.unplayable_note_ids);
        setStringGroups(report.groups);
        setStringAmbiguous(report.ambiguous_note_ids);
        setStringError(null);
      }
    }).catch((reason) => {
      if (current) setStringError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (current) setStringBusy(false);
    });
    return () => { current = false; };
  }, [
    mode, destinationTuning?.tuning, destinationTuning?.capo, destinationTuning?.fretCount,
    result.groups, sourceNotes, sourceTrack.id, capacity, stringCount,
  ]);

  async function selectUnplayable() {
    const tuning = stringTuningForTrack(sourceTrack, doc);
    if (!tuning) return;
    setStringBusy(true);
    setStringError(null);
    try {
      const report = await api.stringPlayability(
        [{
          id: sourceTrack.id,
          tuning: tuning.tuning,
          capo: tuning.capo,
          fret_count: tuning.fretCount,
        }],
        sourceNotes.map((note) => ({
          id: note.id,
          track_id: sourceTrack.id,
          pitch: note.pitch,
          start: note.start,
          end: note.end,
        })),
      );
      setStringReport(report.unplayable_note_ids);
      onSelectNotes(report.unplayable_note_ids);
    } catch (reason) {
      setStringError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setStringBusy(false);
    }
  }

  const selectedCapacity = capacity === "" ? null : Math.max(1, Math.min(64, Number(capacity) || 1));
  const reportCount = stringReport?.length ?? 0;

  return (
    <Modal
      title={`Analyze ${sourceTrack.name}`}
      subtitle="Validation is non-destructive. Separation keeps every note and applies as one undoable edit."
      onClose={onClose}
    >
      <div className="max-h-[70vh] space-y-5 overflow-y-auto pr-1">
        <section className="space-y-3">
          <h3 className="text-[13px] font-semibold text-content">Select and validate</h3>
          <label className="flex items-center justify-between gap-3 text-xs text-muted">
            Maximum overlapping notes
            <input
              type="number"
              min={1}
              max={64}
              value={sourceTrack.maxPolyphony === null ? "" : sourceTrack.maxPolyphony ?? (maxTrackPolyphony ?? "")}
              aria-label={`Maximum polyphony for ${sourceTrack.name}`}
              placeholder="Unlimited"
              onChange={(event) => {
                const text = event.target.value;
                onMaxPolyphonyChange(sourceTrack.id, text === "" ? null : Math.max(1, Math.min(64, Number(text) || 1)));
              }}
              className="w-24 rounded border border-line bg-panel px-2 py-1.5 text-right text-sm text-content"
            />
          </label>
          <p className="text-xs text-muted">
            {outside.length} out of range · {excessive.length} in excessive overlaps
          </p>
          <label className="flex items-center justify-between text-xs text-muted">
            Pitch selection threshold
            <input
              aria-label="Pitch selection threshold"
              type="number"
              min={0}
              max={127}
              value={threshold}
              onChange={(event) => setThreshold(Math.max(0, Math.min(127, Number(event.target.value) || 0)))}
              className="w-20 rounded border border-line bg-panel px-2 py-1.5 text-right text-sm text-content"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!outside.length} onClick={() => onSelectNotes(outside.map((note) => note.id))}>
              Select out-of-range
            </Button>
            <Button disabled={!excessive.length} onClick={() => onSelectNotes(excessive.map((note) => note.id))}>
              Select excessive overlaps
            </Button>
            <Button
              disabled={!sourceNotes.some((note) => note.pitch > threshold)}
              onClick={() => onSelectNotes(sourceNotes.filter((note) => note.pitch > threshold).map((note) => note.id))}
            >
              Select above pitch
            </Button>
            <Button
              disabled={!sourceNotes.some((note) => note.pitch < threshold)}
              onClick={() => onSelectNotes(sourceNotes.filter((note) => note.pitch < threshold).map((note) => note.id))}
            >
              Select below pitch
            </Button>
            {stringTuningForTrack(sourceTrack, doc) && (
              <Button disabled={stringBusy} onClick={() => void selectUnplayable()}>
                {stringBusy ? "Checking…" : "Select unplayable chords"}
              </Button>
            )}
            <Button
              disabled={!outside.length}
              onClick={() => setCorrectionPreview(corrections)}
            >
              Preview octave folding
            </Button>
          </div>
          {correctionPreview && (
            <div className="rounded border border-line bg-canvas p-3 text-xs text-muted">
              <p>{correctionPreview.length} notes can be folded by octaves into the configured range.</p>
              <div className="mt-2 flex gap-2">
                <Button onClick={() => setCorrectionPreview(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  disabled={!correctionPreview.length}
                  onClick={() => {
                    if (onApplyCorrections(correctionPreview)) onClose();
                  }}
                >
                  Apply folding
                </Button>
              </div>
            </div>
          )}
          {stringReport && <p role="status" className="text-xs text-muted">{reportCount} unplayable notes found.</p>}
          {stringError && <p role="alert" className="text-xs text-danger">{stringError}</p>}
        </section>

        <section className="space-y-3 border-t border-line pt-4">
          <h3 className="text-[13px] font-semibold text-content">Separate voices</h3>
          <Select
            label="Separation mode"
            value={mode}
            options={MODES.filter((option) => option.value !== "playable_strings" || hasStringMode)}
            onChange={setMode}
          />
          {mode === "voices" && (
            <label className="flex items-center justify-between text-xs text-muted">
              Number of voices
              <input
                aria-label="Number of voices"
                type="number"
                min={1}
                max={16}
                value={voiceCount}
                onChange={(event) => setVoiceCount(Math.max(1, Math.min(16, Number(event.target.value) || 1)))}
                className="w-20 rounded border border-line bg-panel px-2 py-1.5 text-right text-sm text-content"
              />
            </label>
          )}
          <label className="flex items-center justify-between text-xs text-muted">
            Maximum notes per destination
            <input
              aria-label="Maximum notes per destination"
              type="number"
              min={1}
              max={64}
              value={capacity}
              placeholder={String(stringCount || 1)}
              onChange={(event) => setCapacity(event.target.value)}
              className="w-20 rounded border border-line bg-panel px-2 py-1.5 text-right text-sm text-content"
            />
          </label>
          {mode === "melody_harmony" && (
            <label className="flex items-center justify-between text-xs text-muted">
              Melody pitch threshold
              <input
                aria-label="Melody pitch threshold"
                type="number"
                min={0}
                max={127}
                value={threshold}
                onChange={(event) => setThreshold(Math.max(0, Math.min(127, Number(event.target.value) || 0)))}
                className="w-20 rounded border border-line bg-panel px-2 py-1.5 text-right text-sm text-content"
              />
            </label>
          )}
          <Select
            label="Destination instrument"
            value={destinationId}
            options={tracks.map((track) => ({ value: track.id, label: `${track.name} · ${track.instrument}` }))}
            onChange={setDestinationId}
          />
          <label className="flex flex-col gap-1 text-xs text-muted">
            Destination track name
            <input
              value={trackName}
              aria-label="Destination track name"
              maxLength={80}
              onChange={(event) => setTrackName(event.target.value)}
              className="rounded border border-line bg-panel px-2 py-1.5 text-sm text-content"
            />
          </label>
          <Checkbox
            label="Keep original as a muted backup"
            checked={preserveBackup}
            onChange={setPreserveBackup}
          />
          <p className="text-xs text-muted">
            {separationResult.groups.length} destination tracks · {separationResult.overloadedIds.size} polyphony conflicts
            {separationResult.ambiguousIds.size ? ` · ${separationResult.ambiguousIds.size} ambiguous assignments` : ""}
            {mode === "playable_strings"
              ? stringBusy
                ? " · checking string/fret feasibility…"
                : stringReport?.length
                  ? ` · ${stringReport.length} notes in unplayable combinations`
                  : stringReport
                    ? " · all combinations fit the selected tuning"
                    : ""
              : ""}
          </p>
          {separationResult.ambiguousIds.size > 0 && (
            <p className="text-xs text-muted">
              Ambiguous notes: {[...separationResult.ambiguousIds].slice(0, 8).join(", ")}
            </p>
          )}
          {mode === "playable_strings" && stringReport?.length ? (
            <p className="text-xs text-warn">
              Unplayable notes: {stringReport.slice(0, 8).join(", ")}
              {stringReport.length > 8 ? ` and ${stringReport.length - 8} more` : ""}
            </p>
          ) : null}
          {separationResult.groups.map((group, index) => (
            <div key={index} className="flex items-center justify-between rounded border border-line bg-canvas px-3 py-2">
              <span className="text-xs text-content">{result.labels[index]} · {group.length} notes</span>
              <Button onClick={() => onAudition(destination.instrument, group)}>Audition</Button>
            </div>
          ))}
          {selectedCapacity === null && (
            <p className="text-xs text-muted">Unlimited destination polyphony is enabled.</p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              disabled={
                !separationResult.groups.length ||
                separationResult.overloadedIds.size > 0 ||
                (mode === "playable_strings" && (stringBusy || stringError !== null))
              }
              onClick={() => {
                if (onSeparate(separationResult, destination, trackName, preserveBackup)) onClose();
              }}
            >
              Separate as one undoable edit
            </Button>
          </div>
        </section>
      </div>
    </Modal>
  );
}
