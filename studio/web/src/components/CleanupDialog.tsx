import { useMemo, useState } from "react";
import type { ProjectNote, ProjectTrack } from "../api";
import type { BeatGrid } from "../pianoroll";
import {
  cleanupCandidates,
  cleanupPatch,
  DEFAULT_CLEANUP_OPTIONS,
  type CleanupOptions,
} from "../editor/cleanup";
import type { Patch } from "../editor/noteStore";
import { pitchName } from "../editor/gestures";
import { Button, Checkbox, Modal } from "./ui";

function NumberField(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const { label, value, min, max, step, onChange } = props;
  return (
    <label className="flex items-center justify-between gap-3 text-[13px] text-content">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next) && next >= min && next <= max) onChange(next);
        }}
        className="w-24 rounded border border-line bg-canvas px-2 py-1 text-right tabular"
      />
    </label>
  );
}

export function CleanupDialog(props: {
  notes: ProjectNote[];
  tracks: ProjectTrack[];
  selectedIds: ReadonlySet<string>;
  grid: BeatGrid | null;
  onApply: (patch: Patch) => boolean;
  onSelectNotes: (ids: string[]) => void;
  onSelectOutOfRange: () => void;
  onClose: () => void;
}) {
  const { notes, tracks, selectedIds, grid, onApply, onSelectNotes, onSelectOutOfRange, onClose } = props;
  const [options, setOptions] = useState(DEFAULT_CLEANUP_OPTIONS);
  const [previewReady, setPreviewReady] = useState(false);
  const candidates = useMemo(
    () => cleanupCandidates(notes, tracks, options),
    [notes, tracks, options],
  );
  const patch = useMemo(
    () => cleanupPatch(notes, selectedIds, grid, options),
    [notes, selectedIds, grid, options],
  );
  const changed = (next: Partial<CleanupOptions>) => {
    setOptions((current) => ({ ...current, ...next }));
    setPreviewReady(false);
  };
  const directRemovals = new Set<string>();
  if (options.removeShort) for (const note of candidates.short) directRemovals.add(note.id);
  if (options.removeQuiet) for (const note of candidates.quiet) directRemovals.add(note.id);
  const mergeRemoved = (patch.remove ?? []).filter((note) => !directRemovals.has(note.id)).length;
  const removed = directRemovals.size;
  const totalRemoved = patch.remove?.length ?? 0;
  const updateCount = patch.update?.length ?? 0;
  const hasChanges = removed > 0 || updateCount > 0;
  const previewRows = [
    ...(patch.update ?? []).map(({ before, after }) =>
      before.end !== after.end
        ? `Merge ${before.id}: end ${before.end.toFixed(2)} → ${after.end.toFixed(2)}`
        : `Quantize ${before.id}: ${before.start.toFixed(2)} → ${after.start.toFixed(2)}`,
    ),
    ...(patch.remove ?? []).map((note) => {
      if (directRemovals.has(note.id)) {
        const reasons = [
          options.removeShort && candidates.short.some((item) => item.id === note.id) ? "short" : "",
          options.removeQuiet && candidates.quiet.some((item) => item.id === note.id) ? "quiet" : "",
        ].filter(Boolean);
        return `Remove ${note.id} (${pitchName(note.pitch)}, ${reasons.join(" and ")})`;
      }
      const survivor = patch.update?.find(
        ({ before, after }) =>
          before.pitch === note.pitch &&
          before.trackId === note.trackId &&
          after.start <= note.start &&
          after.end >= note.end,
      )?.before;
      return `Merge ${note.id} into ${survivor?.id ?? "same-pitch note"}`;
    }),
  ];

  return (
    <Modal
      title="Assisted cleanup"
      subtitle="Review every proposed change before applying it. Any deletion or merge can be undone as one edit."
      onClose={onClose}
    >
      <div className="flex max-h-[68vh] flex-col gap-4 overflow-y-auto">
        <div className="grid gap-2 rounded border border-line bg-canvas p-3">
          <NumberField
            label="Shorter than (seconds)"
            value={options.shorterThan}
            min={0}
            max={2}
            step={0.01}
            onChange={(value) => changed({ shorterThan: value })}
          />
          <NumberField
            label="Velocity below"
            value={options.quieterThan}
            min={1}
            max={127}
            step={1}
            onChange={(value) => changed({ quieterThan: value })}
          />
          <NumberField
            label="Merge gap at most (seconds)"
            value={options.mergeWithin}
            min={0}
            max={2}
            step={0.01}
            onChange={(value) => changed({ mergeWithin: value })}
          />
        </div>

        <div className="grid gap-2">
          <Checkbox
            checked={options.mergeNearby}
            onChange={(mergeNearby) => changed({ mergeNearby })}
            label={`Merge nearby same-pitch notes (${candidates.mergeGroups.length} groups)`}
            hint="Only notes on the same track are considered; the earliest note's velocity is retained."
          />
          <Checkbox
            checked={options.removeShort}
            onChange={(removeShort) => changed({ removeShort })}
            label={`Remove short notes (${candidates.short.length})`}
            hint="Drum hits are excluded because their duration is not musically meaningful."
          />
          <Checkbox
            checked={options.removeQuiet}
            onChange={(removeQuiet) => changed({ removeQuiet })}
            label={`Remove notes below velocity (${candidates.quiet.length})`}
          />
          <Checkbox
            checked={Boolean(grid) && options.quantizeSelected}
            onChange={(quantizeSelected) => changed({ quantizeSelected: Boolean(grid) && quantizeSelected })}
            label={`Quantize selected notes (${selectedIds.size})`}
            hint={grid ? "Moves note onsets to the nearest grid step; duration is preserved." : "A beat grid is required."}
          />
        </div>

        <section className="rounded border border-line bg-canvas p-3 text-[13px]">
          <h3 className="font-medium text-content">Findings</h3>
          <p className="mt-1 text-muted">
            {candidates.duplicates.length.toLocaleString()} notes overlap another note of the same pitch on
            their track.
          </p>
          {candidates.duplicates.length > 0 && (
            <Button
              className="mt-2"
              onClick={() => {
                onSelectNotes(candidates.duplicates.map((note) => note.id));
                onClose();
              }}
            >
              Select overlapping duplicates
            </Button>
          )}
          <p className="mt-2 text-muted">
            {candidates.outOfRange.length.toLocaleString()} notes are outside configured instrument ranges.
          </p>
          {candidates.outOfRange.length > 0 && (
            <Button className="mt-2" onClick={() => { onSelectOutOfRange(); onClose(); }}>
              Select out-of-range notes
            </Button>
          )}
          {previewReady && (
            <div role="status" className="mt-3 text-content">
              <p>
                Preview: {mergeRemoved.toLocaleString()} notes merged, {removed.toLocaleString()} notes
                removed, {updateCount.toLocaleString()} notes updated.
              </p>
              <ul className="mt-2 max-h-36 overflow-y-auto text-xs text-muted">
                {previewRows.slice(0, 30).map((row, index) => <li key={`${index}-${row}`}>{row}</li>)}
                {previewRows.length > 30 && <li>and {(previewRows.length - 30).toLocaleString()} more…</li>}
                {previewRows.length === 0 && <li>No changes selected.</li>}
              </ul>
            </div>
          )}
        </section>

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Close</Button>
          <Button onClick={() => setPreviewReady(true)}>Preview changes</Button>
          <Button
            variant="primary"
            disabled={!previewReady || !hasChanges}
            onClick={() => {
              if (totalRemoved > 0 && !window.confirm(`Apply preview and remove or merge ${totalRemoved} notes?`)) return;
              if (onApply(patch)) onClose();
            }}
          >
            Apply preview
          </Button>
        </div>
      </div>
    </Modal>
  );
}
