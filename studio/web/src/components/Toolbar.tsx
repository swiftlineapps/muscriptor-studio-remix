import { Activity, ArrowUpDown, Check, CircleHelp, Magnet, Maximize2, Minus, Music2, Pencil, Plus, Redo2, RotateCcw, SlidersHorizontal, Split, Trash2, Undo2, WandSparkles, X } from "lucide-react";
import type { ReactNode } from "react";
import type { NoteStore } from "../editor/noteStore";
import type { RollEditor } from "../editor/rollEditor";
import type { GridDisplay, PianoRoll } from "../pianoroll";
import { Button, Checkbox, IconButton, Popover, Segmented, Toggle } from "./ui";

type DisplaySwitch = Exclude<keyof GridDisplay, "timeUnit">;

const DISPLAY: { key: DisplaySwitch; label: string; hint: string }[] = [
  { key: "secondMarkers", label: "Grid lines", hint: "Vertical lines for bars and beats, or seconds." },
  { key: "pitchLanes", label: "Pitch lanes", hint: "Shaded rows, so neighbouring pitches are easy to tell apart." },
  { key: "pitchLines", label: "Pitch lines", hint: "Thin horizontal lines between each pitch row." },
  { key: "keyboard", label: "Keyboard", hint: "Piano keys and note names on the left edge." },
  { key: "chords", label: "Chords", hint: "Detected chord names along the top." },
];

const SHORTCUTS: [string, string][] = [
  ["Click, Shift+click, right-click", "Select notes; right-click opens commands"],
  ["Drag empty space", "Select an area"],
  ["Drag a note", "Move it"],
  ["Drag a note's edge", "Change its length"],
  ["Double-click", "Add a note"],
  ["Delete", "Delete selected notes"],
  ["Arrow keys", "Move by a grid step or a semitone"],
  ["Shift+Up/Down", "Move by an octave"],
  ["Ctrl+Z, Ctrl+Y", "Undo, redo"],
  ["Ctrl+J", "Merge selected notes"],
  ["Ctrl+C, Ctrl+V", "Copy, paste at the playhead"],
  ["Alt while dragging", "Ignore snap"],
  ["Space", "Play or pause"],
  ["Drag the time ruler", "Choose a range"],
];

export function EditControls(props: {
  editing: boolean;
  snap: boolean;
  snapAvailable: boolean;
  scaleLock: boolean;
  scaleAvailable: boolean;
  editor: RollEditor | null;
  store: NoteStore | null;
  onEditing: (on: boolean) => void;
  onSnap: (on: boolean) => void;
  onScaleLock: (on: boolean) => void;
  onSplit: () => void;
  onFinishSplit: () => void;
  onTransposeSong: () => void;
  onInstrumentRanges: () => void;
  onAssistedCleanup: () => void;
}) {
  const { editing, snap, snapAvailable, scaleLock, scaleAvailable, editor, store } = props;
  const { onEditing, onSnap, onScaleLock, onSplit, onFinishSplit, onTransposeSong, onInstrumentRanges, onAssistedCleanup } = props;
  return (
    <>
      <Toggle pressed={editing} onClick={() => onEditing(!editing)}>
        <Pencil size={14} />
        Edit notes
      </Toggle>
      {!editing && (
        <span
          role="status"
          title="Canvas clicks and drags seek playback while note editing is off."
          className="max-w-64 truncate px-1 text-xs text-muted"
        >
          Editing is off. Turn on Edit notes to select, drag, or right-click notes.
        </span>
      )}
      {editing && editor?.splitting && (
        <>
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
          <Button variant="primary" disabled={!editor.canFinishSplit} onClick={onFinishSplit}>
            <Check size={15} />
            Finish split
          </Button>
          <Button className="ml-1" onClick={() => editor.cancelSplit()}>
            <X size={15} />
            Cancel
          </Button>
          <span role="status" aria-label="Split" className="tabular ml-2 text-xs text-muted">
            {editor.markedCount > 0
              ? `${editor.markedCount.toLocaleString()} solo ${editor.markedCount === 1 ? "note" : "notes"} for the new track. Click a note to change it.`
              : "No clear solo. Click notes to mark them."}
          </span>
        </>
      )}
      {editing && !editor?.splitting && (
        <>
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
          <IconButton label="Undo" disabled={!store?.canUndo} onClick={() => editor?.undo()}>
            <Undo2 size={15} />
          </IconButton>
          <IconButton label="Redo" disabled={!store?.canRedo} onClick={() => editor?.redo()}>
            <Redo2 size={15} />
          </IconButton>
          <IconButton
            label="Delete selected notes"
            disabled={!editor?.hasSelection}
            onClick={() => editor?.deleteSelection()}
          >
            <Trash2 size={15} />
          </IconButton>
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
          <Toggle
            title={snapAvailable ? "Moved notes land on the beat grid. Hold Alt while dragging to ignore it." : "Snap needs a beat grid"}
            pressed={snap && snapAvailable}
            disabled={!snapAvailable}
            onClick={() => onSnap(!snap)}
          >
            <Magnet size={15} />
            Snap
          </Toggle>
          <Toggle
            title={scaleAvailable ? "Moved and added notes land on the key's scale" : "This needs a key"}
            pressed={scaleLock && scaleAvailable}
            disabled={!scaleAvailable}
            onClick={() => onScaleLock(!scaleLock)}
          >
            <Music2 size={15} />
            Stay in key
          </Toggle>
          <Button
            className="ml-1"
            title={editor?.canSplit ? "Guess the chords and the solo, and split them into two tracks" : "Choose a pitched track to split"}
            disabled={!editor?.canSplit}
            onClick={onSplit}
          >
            <Split size={15} />
            Split track
          </Button>
          <Button className="ml-1" onClick={onTransposeSong}>
            <ArrowUpDown size={15} />
            Transpose song
          </Button>
          <Button onClick={onInstrumentRanges}>
            <Activity size={15} />
            Ranges
          </Button>
          <Button onClick={onAssistedCleanup}>
            <WandSparkles size={15} />
            Clean up
          </Button>
          <span role="status" aria-label="Selection" className="tabular ml-2 text-xs text-muted">
            {editor?.status || "Click a note to select it. Double-click to add one."}
          </span>
        </>
      )}
    </>
  );
}

export function RollToolbar(props: {
  roll: PianoRoll | null;
  display: GridDisplay;
  onDisplay: (display: GridDisplay) => void;
  /** Bars need a detected tempo. */
  hasBars: boolean;
  children?: ReactNode;
}) {
  const { roll, display, onDisplay, hasBars, children } = props;
  return (
    <div className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line px-2">
      {children}
      <div className="ml-auto flex items-center gap-0.5">
        {hasBars && (
          <Segmented
            label="Timeline"
            className="mr-2"
            value={display.timeUnit}
            options={[
              { value: "bars", label: "Bars" },
              { value: "seconds", label: "Time" },
            ]}
            onChange={(timeUnit) => onDisplay({ ...display, timeUnit })}
          />
        )}
        <IconButton label="Fit all notes" onClick={() => roll?.fitNotes()}>
          <Maximize2 size={15} />
        </IconButton>
        <IconButton label="Reset zoom" onClick={() => roll?.resetZoom()}>
          <RotateCcw size={15} />
        </IconButton>
        <IconButton label="Zoom out" onClick={() => roll?.zoomStep(0.8)}>
          <Minus size={15} />
        </IconButton>
        <IconButton label="Zoom in" onClick={() => roll?.zoomStep(1.25)}>
          <Plus size={15} />
        </IconButton>
        <Popover
          align="right"
          className="w-72 p-4"
          trigger={(open, toggle) => (
            <IconButton label="Display options" pressed={open} onClick={toggle}>
              <SlidersHorizontal size={15} />
            </IconButton>
          )}
        >
          <div className="flex flex-col gap-3">
            {DISPLAY.map(({ key, label, hint }) => (
              <Checkbox
                key={key}
                label={label}
                hint={hint}
                checked={display[key]}
                onChange={(checked) => onDisplay({ ...display, [key]: checked })}
              />
            ))}
          </div>
        </Popover>
        <Popover
          align="right"
          className="w-80 p-4"
          trigger={(open, toggle) => (
            <IconButton label="Keyboard shortcuts" pressed={open} onClick={toggle}>
              <CircleHelp size={15} />
            </IconButton>
          )}
        >
          <h3 className="mb-2 text-sm font-semibold text-content">Shortcuts</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
            {SHORTCUTS.map(([keys, action]) => (
              <div key={keys} className="contents">
                <dt className="font-medium whitespace-nowrap text-content">{keys}</dt>
                <dd className="text-muted">{action}</dd>
              </div>
            ))}
          </dl>
        </Popover>
      </div>
    </div>
  );
}
