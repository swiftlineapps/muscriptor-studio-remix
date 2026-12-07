import { useMemo, useState } from "react";
import type { ChosenKey, ProjectNote, ProjectTrack } from "../api";
import { keyInterval, previewSongTranspose, type KeyDirection } from "../editor/songTranspose";
import { Button, Modal, Select } from "./ui";

const KEY_NAMES = ["C", "C♯/D♭", "D", "D♯/E♭", "E", "F", "F♯/G♭", "G", "G♯/A♭", "A", "A♯/B♭", "B"];
const modes = ["major", "minor"] as const;
const keyOptions = modes.flatMap((mode) =>
  KEY_NAMES.map((name, tonic) => ({
    value: `${tonic}:${mode}`,
    label: `${name} ${mode}`,
  })),
);

function parseKey(value: string): ChosenKey {
  const [tonic, mode] = value.split(":");
  return { tonic: Number(tonic), mode: mode as ChosenKey["mode"] };
}

export function SongTransposeDialog(props: {
  notes: ProjectNote[];
  tracks: ProjectTrack[];
  currentKey: ChosenKey | null;
  onApply: (semitones: number) => boolean;
  onClose: () => void;
}) {
  const { notes, tracks, currentKey, onApply, onClose } = props;
  const initialKey = currentKey ?? { tonic: 0, mode: "major" as const };
  const [method, setMethod] = useState<"semitones" | "key">("semitones");
  const [semitones, setSemitones] = useState(2);
  const [source, setSource] = useState(initialKey);
  const [targetTonic, setTargetTonic] = useState(initialKey.tonic);
  const [direction, setDirection] = useState<KeyDirection>("shortest");
  const [allowOutOfRange, setAllowOutOfRange] = useState(false);
  const target = { tonic: targetTonic, mode: source.mode };
  const interval = method === "semitones" ? semitones : keyInterval(source, target, direction);
  const preview = useMemo(
    () => previewSongTranspose(notes, tracks, interval),
    [notes, tracks, interval],
  );
  const unchanged = interval === 0 || preview.changed === 0;
  const blocked = preview.invalidPitches.length > 0;

  return (
    <Modal
      title="Transpose entire song"
      subtitle="All pitched tracks move together; percussion, timing, velocity and duration stay unchanged."
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        <Select
          label="Transposition method"
          value={method}
          options={[
            { value: "semitones", label: "Signed semitones" },
            { value: "key", label: "From key to key" },
          ]}
          onChange={(value) => {
            setMethod(value as "semitones" | "key");
            setAllowOutOfRange(false);
          }}
        />
        {method === "semitones" ? (
          <label className="flex items-center justify-between gap-4 text-sm text-content">
            <span>Semitones</span>
            <input
              type="number"
              min={-127}
              max={127}
              step={1}
              value={semitones}
              aria-label="Song semitone interval"
              onChange={(event) => {
                setSemitones(Number(event.target.value));
                setAllowOutOfRange(false);
              }}
              className="w-24 rounded border border-line bg-canvas px-2 py-1 text-right tabular"
            />
          </label>
        ) : (
          <>
            <Select
              label="Source key"
              value={`${source.tonic}:${source.mode}`}
              options={keyOptions}
              onChange={(value) => {
                const next = parseKey(value);
                setSource(next);
                setTargetTonic(next.tonic);
                setAllowOutOfRange(false);
              }}
            />
            <Select
              label="Target key"
              value={`${targetTonic}:${source.mode}`}
              options={KEY_NAMES.map((name, tonic) => ({
                value: `${tonic}:${source.mode}`,
                label: `${name} ${source.mode}`,
              }))}
              onChange={(value) => {
                setTargetTonic(parseKey(value).tonic);
                setAllowOutOfRange(false);
              }}
            />
            <Select
              label="Interval direction"
              value={direction}
              options={[
                { value: "shortest", label: "Shortest interval" },
                { value: "up", label: "Upward interval" },
                { value: "down", label: "Downward interval" },
              ]}
              onChange={(value) => {
                setDirection(value as KeyDirection);
                setAllowOutOfRange(false);
              }}
            />
          </>
        )}

        <div className="rounded border border-line bg-canvas px-3 py-2 text-[13px]">
          <p className="font-medium text-content">
            {interval > 0 ? "+" : ""}
            {interval} semitones · {preview.changed.toLocaleString()} notes
          </p>
          {blocked && (
            <p role="alert" className="mt-1 text-danger">
              {preview.invalidPitches.length.toLocaleString()} notes would leave MIDI pitch range 0–127.
              Change the interval; nothing will be clamped.
            </p>
          )}
          {preview.outOfRange.length > 0 && (
            <label className="mt-2 flex items-start gap-2 text-warning">
              <input
                type="checkbox"
                checked={allowOutOfRange}
                onChange={(event) => setAllowOutOfRange(event.target.checked)}
              />
              <span>
                {preview.outOfRange.length.toLocaleString()} notes will be outside their instrument ranges.
                Proceed anyway.
              </span>
            </label>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={blocked || unchanged || (preview.outOfRange.length > 0 && !allowOutOfRange)}
            onClick={() => {
              if (onApply(interval)) onClose();
            }}
          >
            Apply as one undoable edit
          </Button>
        </div>
      </div>
    </Modal>
  );
}
