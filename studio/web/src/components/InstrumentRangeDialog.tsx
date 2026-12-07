import { useState } from "react";
import type { ProjectNote, ProjectTrack } from "../api";
import { pitchName } from "../editor/gestures";
import {
  notesOutOfRange,
  previewRangeCorrections,
  trackPitchRange,
  type RangeCorrection,
} from "../editor/instrumentRanges";
import { Button, Modal } from "./ui";

export function InstrumentRangeDialog(props: {
  notes: ProjectNote[];
  tracks: ProjectTrack[];
  onRangeChange: (trackId: string, range: { low: number | null; high: number | null }) => boolean;
  onSelectOutOfRange: (trackId?: string) => void;
  onApplyCorrections: (corrections: RangeCorrection[]) => boolean;
  onClose: () => void;
}) {
  const { notes, tracks, onRangeChange, onSelectOutOfRange, onApplyCorrections, onClose } = props;
  const [preview, setPreview] = useState<RangeCorrection[] | null>(null);
  const count = notesOutOfRange(notes, tracks).length;

  return (
    <Modal
      title="Instrument ranges"
      subtitle="Ranges flag notes; they never change a note unless you explicitly apply a correction."
      onClose={onClose}
    >
      <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto">
        {tracks.map((track) => {
          const range = trackPitchRange(track);
          const outside = notesOutOfRange(notes, tracks, track.id);
          const change = (side: "low" | "high", value: string) => {
            const parsed = value === "" ? null : Number(value);
            if (parsed !== null && (!Number.isInteger(parsed) || parsed < 0 || parsed > 127)) return;
            const next = { ...range, [side]: parsed };
            if (next.low !== null && next.high !== null && next.low > next.high) return;
            setPreview(null);
            onRangeChange(track.id, next);
          };
          return (
            <section key={track.id} className="rounded border border-line bg-canvas p-3">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="truncate text-sm font-medium text-content">{track.name}</h3>
                <span className="shrink-0 text-xs text-muted">
                  {outside.length.toLocaleString()} out of range
                </span>
              </div>
              <div className="flex items-end gap-3">
                <label className="flex flex-1 flex-col gap-1 text-xs text-muted">
                  Minimum MIDI pitch
                  <input
                    type="number"
                    min={0}
                    max={127}
                    value={range.low ?? ""}
                    aria-label={`${track.name} minimum pitch`}
                    onChange={(event) => change("low", event.target.value)}
                    className="w-full rounded border border-line bg-panel px-2 py-1.5 text-sm text-content"
                  />
                </label>
                <label className="flex flex-1 flex-col gap-1 text-xs text-muted">
                  Maximum MIDI pitch
                  <input
                    type="number"
                    min={0}
                    max={127}
                    value={range.high ?? ""}
                    aria-label={`${track.name} maximum pitch`}
                    onChange={(event) => change("high", event.target.value)}
                    className="w-full rounded border border-line bg-panel px-2 py-1.5 text-sm text-content"
                  />
                </label>
                <Button
                  disabled={outside.length === 0}
                  onClick={() => {
                    onSelectOutOfRange(track.id);
                    onClose();
                  }}
                >
                  Select
                </Button>
              </div>
            </section>
          );
        })}
        <div className="rounded border border-line bg-canvas p-3 text-[13px] text-muted">
          <p>
            {count.toLocaleString()} notes are currently outside configured ranges. They are outlined in
            red on the roll; percussion is excluded.
          </p>
          {preview === null ? (
            <Button className="mt-3" disabled={count === 0} onClick={() => setPreview(previewRangeCorrections(notes, tracks))}>
              Preview octave folding
            </Button>
          ) : (
            <>
              {preview.length === 0 ? (
                <p className="mt-2">No out-of-range note can be moved into range by an octave shift.</p>
              ) : (
                <ul className="mt-2 max-h-32 overflow-y-auto">
                  {preview.slice(0, 12).map(({ note, pitch }) => (
                    <li key={note.id}>
                      {note.instrument}: {pitchName(note.pitch)} → {pitchName(pitch)}
                    </li>
                  ))}
                  {preview.length > 12 && <li>and {(preview.length - 12).toLocaleString()} more…</li>}
                </ul>
              )}
              <div className="mt-3 flex gap-2">
                <Button onClick={() => setPreview(null)}>Back</Button>
                <Button
                  variant="primary"
                  disabled={preview.length === 0}
                  onClick={() => {
                    if (onApplyCorrections(preview)) onClose();
                  }}
                >
                  Apply preview as one undoable edit
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
