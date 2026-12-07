import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { AudioEngine } from "../audio";
import type { RollEditor } from "../editor/rollEditor";
import { KEY_WIDTH, PianoRoll, RULER_H, type GridDisplay } from "../pianoroll";
import { displayName } from "../instruments";

export function PianoRollCanvas(props: {
  rollRef: RefObject<PianoRoll | null>;
  editorRef: RefObject<RollEditor | null>;
  audio: AudioEngine;
  display: GridDisplay;
  onRange: (range: { start: number; end: number } | null) => void;
  setUserScrolled: Dispatch<SetStateAction<boolean>>;
  onSelectOutOfRange: () => void;
  onSelectExcessivePolyphony: () => void;
  onSelectUnplayable: () => void;
  onFoldOutOfRange: () => void;
  canValidateStrings: boolean;
}) {
  const {
    rollRef, editorRef, audio, display, onRange, setUserScrolled,
    onSelectOutOfRange, onSelectExcessivePolyphony, onSelectUnplayable,
    onFoldOutOfRange, canValidateStrings,
  } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; pitch: number; time: number } | null>(null);
  const [velocity, setVelocity] = useState(100);
  const [transposeBy, setTransposeBy] = useState(1);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menu) menuRef.current?.focus();
  }, [menu]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const roll = new PianoRoll(canvas);
    roll.setDisplay(display);
    rollRef.current = roll;

    // Wheel bindings follow the DAW convention (Ableton / FL / Reaper):
    //   ctrl/cmd + scroll → zoom the time axis (also what a macOS trackpad
    //                       pinch fires, so pinch zooms the timeline);
    //   alt/option + scroll → zoom the pitch axis;
    //   shift + scroll → pan the time axis;
    //   plain scroll → vertical wheel pans the pitch axis, horizontal wheel
    //                  (trackpad) pans time.
    // (Pitch zoom via the key strip is the click-drag gesture below.)
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.01);
      if (e.altKey) {
        roll.zoomPitch(factor, e.clientY - rect.top);
        setUserScrolled(true);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        roll.zoomTime(factor, e.clientX - rect.left);
        setUserScrolled(true);
        return;
      }
      if (e.shiftKey) {
        const d = e.deltaX !== 0 ? e.deltaX : e.deltaY;
        if (d !== 0) roll.scrollBy(d / roll.pxPerSec);
      } else {
        if (e.deltaX !== 0) roll.scrollBy(e.deltaX / roll.pxPerSec);
        if (e.deltaY !== 0) roll.scrollPitchBy(-e.deltaY);
      }
      setUserScrolled(true);
    };

    // Scrubbing: press-and-drag in the note area moves the playhead live under
    // the cursor (with follow mode on, the view scrolls along). Playback pauses
    // for the duration of the drag and resumes from the release point. The
    // move/up handlers live on the window so the scrub survives the pointer
    // leaving the canvas — dragging out past the left edge clamps to the start.
    // A plain click is just a zero-length scrub, so click-to-seek still works.
    let scrub: { wasPlaying: boolean } | null = null;
    const scrubTo = (clientX: number) => {
      const rect = canvas.getBoundingClientRect();
      // Leaving the canvas on the left means "to the start" — a stationary
      // cursor gets no more mousemove events, so it could never out-scroll
      // the view to reach 0 otherwise.
      const end = audio.duration || Infinity;
      const t =
        clientX < rect.left ? 0 : Math.min(end, Math.max(0, roll.xToSeconds(clientX - rect.left)));
      // Clock-only seek per move (a full seek() re-schedules every note); the
      // rAF loop reads it back into the roll's playhead each frame.
      audio.scrubTo(t);
      roll.setPlayhead(t);
    };

    // Ableton-style key-strip gesture: click-drag on the keyboard zooms the
    // pitch axis horizontally (drag right = zoom in) and pans it vertically
    // (grab-style). Anchored on the cursor's pitch.
    let keyDrag: { x: number; y: number } | null = null;
    let editing = false;
    let ruler: { x: number; from: number; moved: boolean } | null = null;
    let rulerRange: { start: number; end: number } | null = null;
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const editor = editorRef.current;
      if (x >= KEY_WIDTH && y < RULER_H) {
        ruler = { x, from: roll.xToSeconds(x), moved: false };
      } else if (x >= KEY_WIDTH && editor?.claims(y)) {
        editing = true;
        editor.down(x, y, e.shiftKey);
      } else if (x >= KEY_WIDTH) {
        setUserScrolled(false);
        scrub = { wasPlaying: audio.state === "started" };
        if (scrub.wasPlaying) audio.pause();
        scrubTo(e.clientX);
      } else {
        keyDrag = { x, y: e.clientY - rect.top };
      }
      e.preventDefault();
    };
    const onContextMenu = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const editor = editorRef.current;
      if (!editor?.claims(y)) return;
      const note = editor.contextMenuAt(x, y);
      if (!note) return;
      e.preventDefault();
      setVelocity(editor.selection[0]?.velocity ?? note.velocity ?? 100);
      setMenu({
        x: Math.min(e.clientX, window.innerWidth - 220),
        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 320)),
        pitch: note.pitch,
        time: roll.xToSeconds(x),
      });
    };
    const onMouseMove = (e: MouseEvent) => {
      if (ruler) {
        const x = e.clientX - canvas.getBoundingClientRect().left;
        if (Math.abs(x - ruler.x) < 4 && !ruler.moved) return;
        ruler.moved = true;
        const end = audio.duration || Infinity;
        const to = Math.min(end, Math.max(0, roll.xToSeconds(x)));
        const from = Math.min(end, ruler.from);
        const free = { start: Math.min(from, to), end: Math.max(from, to) };
        const section = e.altKey ? free : roll.snapToBars(from, to);
        rulerRange = { start: section.start, end: Math.min(end, section.end) };
        roll.setRange(rulerRange);
        return;
      }
      if (editing) {
        const rect = canvas.getBoundingClientRect();
        editorRef.current?.move(e.clientX - rect.left, e.clientY - rect.top, e.altKey);
        return;
      }
      if (scrub) {
        scrubTo(e.clientX);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (keyDrag) {
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const dx = x - keyDrag.x;
        const dy = y - keyDrag.y;
        if (dx !== 0) roll.zoomPitch(Math.exp(dx * 0.01), y);
        if (dy !== 0) roll.scrollPitchBy(dy);
        keyDrag = { x, y };
        setUserScrolled(true);
        return;
      }
      // Hint the gesture with a resize cursor while hovering the key strip.
      const hoverX = e.clientX - rect.left;
      const onRuler = hoverX >= KEY_WIDTH && e.clientY - rect.top < RULER_H;
      canvas.title = onRuler
        ? "Click to jump here. Drag to choose bars to loop or re-transcribe. Hold Alt to drag freely."
        : "";
      canvas.style.cursor =
        hoverX < KEY_WIDTH
          ? "ew-resize"
          : (editorRef.current?.cursorAt(hoverX, e.clientY - rect.top) ?? "default");
    };
    const onDoubleClick = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (x >= KEY_WIDTH) editorRef.current?.add(x, e.clientY - rect.top);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (ruler) {
        // A click moves the playhead and clears the range. A drag keeps it.
        const chosen = rulerRange && rulerRange.end - rulerRange.start >= 0.25 ? rulerRange : null;
        if (ruler.moved) {
          roll.setRange(chosen);
          onRange(chosen);
        } else {
          roll.setRange(null);
          onRange(null);
          const to = Math.min(ruler.from, audio.duration || Infinity);
          audio.seek(to);
          roll.setPlayhead(to);
          setUserScrolled(false);
        }
        ruler = null;
        rulerRange = null;
      }
      if (editing) {
        editing = false;
        const trackId = (e.target as Element).closest<HTMLElement>("[data-track-id]")?.dataset.trackId;
        if (!trackId || !editorRef.current?.dropSelectionOnTrack(trackId)) {
          editorRef.current?.up();
        }
      }
      if (scrub) {
        // One real seek to rebuild the (one-shot) note schedule from the
        // release point, then resume if the drag interrupted playback.
        audio.seek(audio.seconds);
        if (scrub.wasPlaying) audio.play();
        scrub = null;
      }
      keyDrag = null;
    };

    // Touch: one finger drags the view (left/right scrolls time, up/down pans
    // the pitch axis when zoomed); two fingers pinch to zoom — horizontal
    // spread zooms time, vertical spread zooms the pitch axis.
    let pan: { x: number; y: number } | null = null;
    let pinch: { dx: number; dy: number } | null = null;
    const pinchSpan = (t: TouchList) => ({
      dx: Math.abs(t[0].clientX - t[1].clientX),
      dy: Math.abs(t[0].clientY - t[1].clientY),
    });

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = pinchSpan(e.touches);
        pan = null;
        e.preventDefault();
      } else if (e.touches.length === 1) {
        pan = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        const span = pinchSpan(e.touches);
        const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
        const MIN = 12; // ignore tiny spans where the ratio gets noisy
        if (pinch.dx > MIN && span.dx > MIN) roll.zoomTime(span.dx / pinch.dx, cx);
        if (pinch.dy > MIN && span.dy > MIN) roll.zoomPitch(span.dy / pinch.dy, cy);
        pinch = span;
        setUserScrolled(true);
      } else if (pan && e.touches.length === 1) {
        e.preventDefault();
        const t = e.touches[0];
        roll.scrollBy(-(t.clientX - pan.x) / roll.pxPerSec);
        roll.scrollPitchBy(t.clientY - pan.y);
        pan = { x: t.clientX, y: t.clientY };
        setUserScrolled(true);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
      if (e.touches.length === 0) pan = null;
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("touchstart", onTouchStart, { passive: false });
    canvas.addEventListener("touchmove", onTouchMove, { passive: false });
    canvas.addEventListener("touchend", onTouchEnd, { passive: false });
    canvas.addEventListener("mousedown", onMouseDown);
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("dblclick", onDoubleClick);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("touchstart", onTouchStart);
      canvas.removeEventListener("touchmove", onTouchMove);
      canvas.removeEventListener("touchend", onTouchEnd);
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("dblclick", onDoubleClick);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    // `display` only seeds the roll; later changes go through setDisplay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audio, rollRef, editorRef, setUserScrolled]);

  const action = (run: (editor: RollEditor) => void) => {
    const editor = editorRef.current;
    if (editor) run(editor);
    setMenu(null);
  };

  return (
    <section className="relative h-full overflow-hidden bg-black">
      <canvas id="piano-roll" className="block h-full w-full" width={1200} height={400} ref={canvasRef} />
      {menu && (
        <>
          <div className="fixed inset-0 z-30" onPointerDown={() => setMenu(null)} />
          <div
            ref={menuRef}
            role="menu"
            aria-label="Note editing"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMenu(null);
              }
            }}
            className="fixed z-40 max-h-[calc(100vh-16px)] min-w-52 overflow-y-auto rounded-panel border border-line-strong bg-panel p-1.5 shadow-pop outline-none"
            style={{ left: menu.x, top: menu.y }}
          >
            <MenuAction onClick={() => {
              onSelectOutOfRange();
              setMenu(null);
            }}>
              Select out-of-range notes
            </MenuAction>
            <MenuAction onClick={() => {
              onSelectExcessivePolyphony();
              setMenu(null);
            }}>
              Select excessive overlaps
            </MenuAction>
            <MenuAction disabled={!canValidateStrings} onClick={() => {
              onSelectUnplayable();
              setMenu(null);
            }}>
              Select unplayable string chords
            </MenuAction>
            <MenuAction onClick={() => {
              onFoldOutOfRange();
              setMenu(null);
            }}>
              Preview octave folding…
            </MenuAction>
            <div className="my-1 border-t border-line" />
            <MenuAction onClick={() => action((editor) => editor.selectTrack())}>Select track</MenuAction>
            <MenuAction onClick={() => action((editor) => editor.selectPitch(menu.pitch, "same"))}>
              Select same pitch
            </MenuAction>
            <MenuAction onClick={() => action((editor) => editor.selectPitch(menu.pitch, "above"))}>
              Select above pitch
            </MenuAction>
            <MenuAction onClick={() => action((editor) => editor.selectPitch(menu.pitch, "below"))}>
              Select below pitch
            </MenuAction>
            <div className="my-1 border-t border-line" />
            <MenuAction
              disabled={!editorRef.current?.canTransposeBy(1)}
              onClick={() => action((editor) => editor.transposeSelection(1))}
            >
              Transpose up one semitone
            </MenuAction>
            <MenuAction
              disabled={!editorRef.current?.canTransposeBy(-1)}
              onClick={() => action((editor) => editor.transposeSelection(-1))}
            >
              Transpose down one semitone
            </MenuAction>
            <MenuAction
              disabled={!editorRef.current?.canTransposeBy(12)}
              onClick={() => action((editor) => editor.transposeSelection(12))}
            >
              Octave up
            </MenuAction>
            <MenuAction
              disabled={!editorRef.current?.canTransposeBy(-12)}
              onClick={() => action((editor) => editor.transposeSelection(-12))}
            >
              Octave down
            </MenuAction>
            <label
              className="flex items-center gap-2 px-2.5 py-1.5 text-[13px] text-content"
              onClick={(e) => e.stopPropagation()}
            >
              <span>Semitones</span>
              <input
                type="number"
                min={-127}
                max={127}
                step={1}
                value={transposeBy}
                aria-label="Transpose semitones"
                onChange={(e) => setTransposeBy(Number(e.target.value))}
                className="w-16 rounded border border-line bg-canvas px-1.5 py-1 text-right tabular"
              />
            </label>
            <MenuAction
              disabled={!transposeBy || !editorRef.current?.canTransposeBy(transposeBy)}
              onClick={() => action((editor) => editor.transposeSelection(transposeBy))}
            >
              Transpose by semitones
            </MenuAction>
            <div className="my-1 border-t border-line" />
            <MenuAction
              disabled={!editorRef.current?.canMergeSelection}
              onClick={() => action((editor) => editor.mergeSelection())}
            >
              Merge notes
            </MenuAction>
            <MenuAction
              disabled={!editorRef.current?.canSplitAt(menu.time)}
              onClick={() => action((editor) => editor.splitSelectionAt(menu.time))}
            >
              Split at clicked position
            </MenuAction>
            <MenuAction
              disabled={!editorRef.current?.canSplitAt(audio.seconds)}
              onClick={() => action((editor) => editor.splitSelectionAt(audio.seconds))}
            >
              Split at playhead
            </MenuAction>
            <label
              className="flex items-center gap-2 px-2.5 py-1.5 text-[13px] text-content"
              onClick={(e) => e.stopPropagation()}
            >
              <span>Velocity</span>
              <input
                type="range"
                min={1}
                max={127}
                value={velocity}
                aria-label="Note velocity"
                onChange={(e) => setVelocity(Number(e.target.value))}
                className="h-4 min-w-0 flex-1 accent-accent"
              />
              <span className="tabular w-6 text-right">{velocity}</span>
            </label>
            <MenuAction
              disabled={!editorRef.current?.hasSelection}
              onClick={() => action((editor) => editor.setSelectionVelocity(velocity))}
            >
              Apply velocity
            </MenuAction>
            <div className="my-1 border-t border-line" />
            {editorRef.current?.availableTracks.length ? (
              <>
                <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Move to track
                </p>
                {editorRef.current.availableTracks.map((track) => (
                  <MenuAction key={`move-${track.id}`} onClick={() => action((editor) => editor.moveSelectionToTrack(track.id))}>
                    {displayName(track.name)}
                  </MenuAction>
                ))}
                <MenuAction onClick={() => action((editor) => editor.extractSelection() !== null)}>
                  Extract to new track
                </MenuAction>
                <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Copy to track
                </p>
                {editorRef.current.availableTracks.map((track) => (
                  <MenuAction key={`copy-${track.id}`} onClick={() => action((editor) => editor.copySelectionToTrack(track.id))}>
                    {displayName(track.name)}
                  </MenuAction>
                ))}
                <div className="my-1 border-t border-line" />
              </>
            ) : null}
            <MenuAction onClick={() => action((editor) => editor.deleteSelection())}>Delete</MenuAction>
          </div>
        </>
      )}
    </section>
  );
}

function MenuAction(props: { onClick: () => void; children: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={props.disabled}
      onClick={props.onClick}
      className="block w-full rounded-control px-2.5 py-1.5 text-left text-[13px] text-content hover:bg-raised disabled:cursor-default disabled:opacity-40"
    >
      {props.children}
    </button>
  );
}
