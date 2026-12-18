import clsx from "clsx";
import { ArrowLeftRight, Music2, Plus, Trash2, Volume2, VolumeX } from "lucide-react";
import { useMemo, useState } from "react";
import type { CustomInstrument, ProjectNote, ProjectTrack } from "../api";
import { canChangeInstrument } from "../editor/changeInstrument";
import { defaultMaxPolyphony } from "../editor/polyphony";
import { baseInstrument, displayName, label } from "../instruments";
import { instrumentColor } from "../pianoroll";
import { InstrumentPicker } from "./InstrumentPicker";
import { InstrumentSwap } from "./InstrumentSwap";
import { IconButton } from "./ui";

const BINS = 80;
const W = 240;
const H = 22;

/** One row per instrument, most notes first, with its note density over time. */
function instrumentRows(notes: ProjectNote[], names: string[]) {
  const end = notes.reduce((max, n) => Math.max(max, n.end), 0.001);
  const bins = new Map<string, Float64Array>();
  const counts = new Map<string, number>(names.map((n) => [n, 0]));
  for (const n of notes) {
    counts.set(n.instrument, (counts.get(n.instrument) ?? 0) + 1);
    let row = bins.get(n.instrument);
    if (!row) bins.set(n.instrument, (row = new Float64Array(BINS)));
    row[Math.min(BINS - 1, Math.floor((n.start / end) * BINS))] += 1;
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => {
      const row = bins.get(name) ?? new Float64Array(BINS);
      const peak = Math.max(1, ...row);
      const line = Array.from(row, (v, i) => `${(i / (BINS - 1)) * W},${H - (v / peak) * (H - 2)}`);
      return { name, count, points: `0,${H} ${line.join(" ")} ${W},${H}` };
    });
}

export function InstrumentPanel(props: {
  notes: ProjectNote[];
  names: string[];
  tracks: ProjectTrack[];
  labels: Record<string, string>;
  customInstruments: CustomInstrument[];
  trackIds: Record<string, string>;
  muted: Set<string>;
  solo: Set<string>;
  volumes: Record<string, number>;
  /** Edit mode's instrument, or null outside Edit mode. */
  active: string | null;
  onActivate: (name: string) => void;
  onMute: (name: string) => void;
  onSolo: (name: string) => void;
  onVolume: (name: string, volume: number) => void;
  onHover: (name: string | null) => void;
  onAddCustomInstrument: () => void;
  onAddTrack: ((instrument: string) => void) | null;
  onAddChordTrack: (() => void) | null;
  chordCount: number;
  chordTrackBusy: boolean;
  hasChordTrack: boolean;
  onDeleteTrack: ((trackId: string) => void) | null;
  onSelectOutOfRange: (trackId: string) => void;
  onSelectExcessivePolyphony: (trackId: string) => void;
  onSelectUnplayable: (trackId: string) => void;
  onAnalyzeTrack: (trackId: string) => void;
  onMaxPolyphonyChange: (trackId: string, value: number | null) => void;
  /** Give a track's notes to another instrument, or null while that can't happen. */
  onChangeInstrument: ((from: string, to: string) => void) | null;
}) {
  const {
    notes, names, tracks, labels, customInstruments, trackIds, muted, solo, volumes, active,
    onActivate, onMute, onSolo, onVolume, onHover, onAddCustomInstrument,
  } = props;
  const {
    onChangeInstrument, onAddTrack, onAddChordTrack, chordCount, chordTrackBusy, hasChordTrack,
    onDeleteTrack, onSelectOutOfRange, onSelectExcessivePolyphony,
    onSelectUnplayable, onAnalyzeTrack, onMaxPolyphonyChange,
  } = props;
  const rows = useMemo(() => instrumentRows(notes, names), [notes, names]);
  const [changing, setChanging] = useState<string | null>(null);
  const [addingTrack, setAddingTrack] = useState(false);
  const [newTrackInstruments, setNewTrackInstruments] = useState<Set<string>>(new Set());
  return (
    <aside className="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-line bg-panel">
      <div className="flex items-center justify-between px-3 pt-3 pb-1">
        <h2 className="text-[13px] font-semibold text-content">Instruments</h2>
        <div className="flex gap-2">
          {onAddTrack && (
            <button
              type="button"
              aria-expanded={addingTrack}
              onClick={() => {
                setAddingTrack((open) => !open);
                setNewTrackInstruments(new Set());
              }}
              className="text-xs font-medium text-accent hover:underline"
            >
              Add track
            </button>
          )}
          {onAddChordTrack && (
            <IconButton
              label={
                chordTrackBusy
                  ? "Analyzing song-wide chords"
                  : hasChordTrack
                    ? "Song chord track already exists"
                    : chordCount > 0
                      ? "Create a quiet chord track from the whole song"
                      : "No song-wide chords are available yet"
              }
              disabled={chordTrackBusy || chordCount === 0 || hasChordTrack}
              onClick={onAddChordTrack}
              className="!size-7"
            >
              <Music2 size={14} />
            </IconButton>
          )}
          <button
            type="button"
            onClick={onAddCustomInstrument}
            className="text-xs font-medium text-accent hover:underline"
          >
            Add custom
          </button>
        </div>
      </div>
      {addingTrack && onAddTrack && (
        <div className="mx-3 mb-2 rounded-control border border-line p-2">
          <p className="mb-1.5 text-xs text-muted">Choose an instrument for the blank track.</p>
          <InstrumentPicker
            selected={newTrackInstruments}
            onChange={(next) =>
              setNewTrackInstruments(next.size > 1 ? new Set([[...next].at(-1)!]) : next)
            }
          />
          <button
            type="button"
            disabled={newTrackInstruments.size === 0}
            onClick={() => {
              const instrument = [...newTrackInstruments][0];
              if (!instrument) return;
              onAddTrack(instrument);
              setNewTrackInstruments(new Set());
              setAddingTrack(false);
            }}
            className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline disabled:cursor-default disabled:opacity-45"
          >
            <Plus size={13} />
            Create blank track
          </button>
        </div>
      )}
      {active && <p className="px-3 pb-1 text-xs text-muted">Click an instrument to edit its notes.</p>}
      {rows.length === 0 && (
        <p className="px-3 text-xs text-muted">
          {onAddTrack ? "No instrument tracks. Add a blank track to start editing." : "Instruments appear here after transcription."}
        </p>
      )}
      <div className="px-1.5 pb-2">
        {rows.map(({ name, count, points }) => {
          const color = instrumentColor(name);
          const silent = solo.size > 0 ? !solo.has(name) : muted.has(name);
          const trackId = trackIds[name] ?? name;
          const track = tracks.find((candidate) => candidate.id === trackId);
          const customTuning = customInstruments.find((item) => item.id === track?.customInstrumentId)?.tuning;
          const base = baseInstrument(name);
          const hasStringTuning = Boolean(customTuning) ||
            ["acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar", "acoustic_bass", "electric_bass", "contrabass"].includes(base);
          return (
            <div
              key={name}
              data-track-id={trackIds[name] ?? name}
              onClick={() => onActivate(name)}
              onMouseEnter={() => onHover(name)}
              onMouseLeave={() => onHover(null)}
              className={clsx(
                "rounded-control px-1.5 py-1.5",
                active && "cursor-pointer hover:bg-raised",
                active === name && "bg-raised shadow-[inset_2px_0_0_var(--color-accent)]",
              )}
            >
              <div className="flex items-center gap-2">
                <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />
                <div className="min-w-0 flex-1">
                  <div className={clsx("truncate text-[13px] font-medium", silent ? "text-faint" : "text-content")}>
                    {labels[name] ?? displayName(name)}
                  </div>
                  <div className="tabular text-xs text-muted">{count.toLocaleString()} notes</div>
                </div>
                {onChangeInstrument && canChangeInstrument(name) && (
                  <IconButton
                    label={`Change ${label(name)} to another instrument`}
                    pressed={changing === name}
                    data-swap-toggle=""
                    className="!size-7"
                    onClick={(e) => {
                      e.stopPropagation();
                      setChanging((was) => (was === name ? null : name));
                    }}
                  >
                    <ArrowLeftRight size={14} />
                  </IconButton>
                )}
                <IconButton
                  label={`Solo ${label(name)}`}
                  pressed={solo.has(name)}
                  className="!size-7 text-xs font-semibold"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSolo(name);
                  }}
                >
                  S
                </IconButton>
                <IconButton
                  label={`Mute ${label(name)}`}
                  pressed={muted.has(name)}
                  className="!size-7"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMute(name);
                  }}
                >
                  {muted.has(name) ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </IconButton>
                {onDeleteTrack && track && (
                  <IconButton
                    label={`Delete ${track.name} track`}
                    className="!size-7"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDeleteTrack(track.id);
                    }}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </div>
              {count > 0 && (
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="mt-1 block h-5 w-full"
                >
                  <polygon points={points} fill={color} fillOpacity={silent ? 0.1 : 0.28} />
                </svg>
              )}
              <label
                className="mt-1 flex items-center gap-2 px-1 text-xs text-muted"
                onClick={(e) => e.stopPropagation()}
              >
                <span>Vol</span>
                <input
                  type="range"
                  min={0}
                  max={127}
                  step={1}
                  value={volumes[name] ?? 127}
                  aria-label={`Volume for ${label(name)}`}
                  onChange={(e) => onVolume(name, Number(e.target.value))}
                  className="h-4 min-w-0 flex-1 accent-accent"
                />
                <span className="tabular w-6 text-right">{volumes[name] ?? 127}</span>
              </label>
              {active === name && track && (
                <>
                  <label
                    className="mt-1 flex items-center justify-between gap-2 px-1 text-xs text-muted"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>Max notes overlapping</span>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={track.maxPolyphony === null ? "" : track.maxPolyphony ?? defaultMaxPolyphony(track, customInstruments)}
                      placeholder="Unlimited"
                      aria-label={`Maximum polyphony for ${track.name}`}
                      onChange={(event) => {
                        const value = event.target.value;
                        onMaxPolyphonyChange(track.id, value === "" ? null : Math.max(1, Math.min(64, Number(value) || 1)));
                      }}
                      className="w-16 rounded border border-line bg-canvas px-1.5 py-1 text-right text-xs text-content"
                    />
                  </label>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelectOutOfRange(track.id);
                      }}
                      className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-raised hover:text-content"
                    >
                      Select out of range
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelectExcessivePolyphony(track.id);
                      }}
                      className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-raised hover:text-content"
                    >
                      Select overlap conflicts
                    </button>
                    {hasStringTuning && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelectUnplayable(track.id);
                        }}
                        className="rounded px-1.5 py-1 text-[11px] text-muted hover:bg-raised hover:text-content"
                      >
                        Select unplayable chords
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onAnalyzeTrack(track.id);
                      }}
                      className="rounded px-1.5 py-1 text-[11px] font-medium text-accent hover:bg-raised"
                    >
                      Analyze / separate
                    </button>
                  </div>
                </>
              )}
              {changing === name && onChangeInstrument && (
                <InstrumentSwap
                  from={name}
                  customInstruments={customInstruments}
                  onPick={(to) => {
                    setChanging(null);
                    onChangeInstrument(name, to);
                  }}
                  onClose={() => setChanging(null)}
                />
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
