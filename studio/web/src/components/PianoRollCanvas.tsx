import { ChevronRight } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { ProjectNote } from "../api";
import type { AudioEngine } from "../audio";
import type { RollEditor } from "../editor/rollEditor";
import { pitchName } from "../editor/gestures";
import { displayName } from "../instruments";
import { KEY_WIDTH, PianoRoll, RULER_H, type GridDisplay } from "../pianoroll";
import { clampMenuPosition } from "./menuPosition";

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
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    anchorX: number;
    anchorY: number;
    pitch: number;
    time: number;
  } | null>(null);
  const [overlapTip, setOverlapTip] = useState<{ x: number; y: number; notes: ProjectNote[] } | null>(null);
  const [velocity, setVelocity] = useState(100);
  const [transposeBy, setTransposeBy] = useState(1);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menu) menuRef.current?.focus();
  }, [menu?.anchorX, menu?.anchorY]);

  useLayoutEffect(() => {
    if (!menu) return;
    const place = () => {
      const bounds = menuRef.current?.getBoundingClientRect();
      if (!bounds) return;
      const { x, y } = clampMenuPosition(
        menu.anchorX,
        menu.anchorY,
        bounds.width,
        bounds.height,
        window.innerWidth,
        window.innerHeight,
      );
      setMenu((current) => {
        if (current?.anchorX !== menu.anchorX || current.anchorY !== menu.anchorY) return current;
        return current.x === x && current.y === y ? current : { ...current, x, y };
      });
    };
    place();
    const element = menuRef.current;
    const observer = element && typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (observer && element) observer.observe(element);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [menu?.anchorX, menu?.anchorY]);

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
      setOverlapTip(null);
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
      setOverlapTip(null);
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
      setOverlapTip(null);
      setMenu({
        x: e.clientX,
        y: e.clientY,
        anchorX: e.clientX,
        anchorY: e.clientY,
        pitch: note.pitch,
        time: roll.xToSeconds(x),
      });
    };
    const onMouseMove = (e: MouseEvent) => {
      if (menuRef.current) return;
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
      const hoverX = e.clientX - rect.left;
      const hoverY = e.clientY - rect.top;
      if (hoverX >= KEY_WIDTH && hoverX <= rect.width && hoverY >= RULER_H && hoverY <= rect.height) {
        const notes = editorRef.current?.notesAt(hoverX, hoverY) ?? [];
        if (notes.length > 1) {
          setOverlapTip((current) => ({
            x: e.clientX,
            y: e.clientY,
            notes: current?.notes.map((note) => note.id).join() === notes.map((note) => note.id).join()
              ? current.notes
              : notes,
          }));
        } else {
          setOverlapTip(null);
        }
      } else {
        setOverlapTip(null);
      }
      if (keyDrag) {
        const x = hoverX;
        const y = hoverY;
        const dx = x - keyDrag.x;
        const dy = y - keyDrag.y;
        if (dx !== 0) roll.zoomPitch(Math.exp(dx * 0.01), y);
        if (dy !== 0) roll.scrollPitchBy(dy);
        keyDrag = { x, y };
        setUserScrolled(true);
        return;
      }
      // Hint the gesture with a resize cursor while hovering the key strip.
      const onRuler = hoverX >= KEY_WIDTH && hoverY < RULER_H;
      canvas.title = onRuler
        ? "Click to jump here. Drag to choose bars to loop or re-transcribe. Hold Alt to drag freely."
        : "";
      canvas.style.cursor =
        hoverX < KEY_WIDTH
          ? "ew-resize"
          : (editorRef.current?.cursorAt(hoverX, hoverY) ?? "default");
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
            className="fixed z-40 w-60 overflow-y-auto rounded-panel border border-line-strong bg-panel p-1.5 shadow-pop outline-none"
            style={{
              left: menu.x,
              top: menu.y,
              minWidth: "min(13rem, calc(100vw - 16px))",
              maxWidth: "calc(100vw - 16px)",
              maxHeight: "calc(100dvh - 16px)",
            }}
          >
            <MenuGroup title="Select">
              <MenuAction onClick={() => action((editor) => editor.selectTrack())}>Select track</MenuAction>
              <MenuAction onClick={() => action((editor) => editor.selectPitch(menu.pitch, "same"))}>
                Same pitch
              </MenuAction>
              <MenuAction onClick={() => action((editor) => editor.selectPitch(menu.pitch, "above"))}>
                Above this pitch
              </MenuAction>
              <MenuAction onClick={() => action((editor) => editor.selectPitch(menu.pitch, "below"))}>
                Below this pitch
              </MenuAction>
              <MenuAction onClick={() => {
                onSelectOutOfRange();
                setMenu(null);
              }}>
                Out-of-range notes
              </MenuAction>
              <MenuAction onClick={() => {
                onSelectExcessivePolyphony();
                setMenu(null);
              }}>
                Excessive overlaps
              </MenuAction>
              <MenuAction disabled={!canValidateStrings} onClick={() => {
                onSelectUnplayable();
                setMenu(null);
              }}>
                Unplayable string chords
              </MenuAction>
              <MenuAction onClick={() => {
                onFoldOutOfRange();
                setMenu(null);
              }}>
                Preview octave folding…
              </MenuAction>
            </MenuGroup>
            <MenuGroup title="Transpose">
              <MenuAction
                disabled={!editorRef.current?.canTransposeBy(1)}
                onClick={() => action((editor) => editor.transposeSelection(1))}
              >
                Up one semitone
              </MenuAction>
              <MenuAction
                disabled={!editorRef.current?.canTransposeBy(-1)}
                onClick={() => action((editor) => editor.transposeSelection(-1))}
              >
                Down one semitone
              </MenuAction>
              <MenuAction
                disabled={!editorRef.current?.canTransposeBy(12)}
                onClick={() => action((editor) => editor.transposeSelection(12))}
              >
                Up one octave
              </MenuAction>
              <MenuAction
                disabled={!editorRef.current?.canTransposeBy(-12)}
                onClick={() => action((editor) => editor.transposeSelection(-12))}
              >
                Down one octave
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
            </MenuGroup>
            <MenuGroup title="Edit notes">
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
            </MenuGroup>
            <MenuGroup title="Velocity">
              <label
                className="flex items-center gap-2 px-2.5 py-1.5 text-[13px] text-content"
                onClick={(e) => e.stopPropagation()}
              >
                <span>Set to</span>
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
            </MenuGroup>
            {editorRef.current?.availableTracks.length ? (
              <MenuGroup title="Tracks">
                <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Move selection to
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
                  Copy selection to
                </p>
                {editorRef.current.availableTracks.map((track) => (
                  <MenuAction key={`copy-${track.id}`} onClick={() => action((editor) => editor.copySelectionToTrack(track.id))}>
                    {displayName(track.name)}
                  </MenuAction>
                ))}
                <MenuAction
                  disabled={!editorRef.current.hasSelection}
                  onClick={() => action((editor) => editor.copySelectionToNewTrack())}
                >
                  Copy selection to new track
                </MenuAction>
              </MenuGroup>
            ) : null}
            <MenuAction onClick={() => action((editor) => editor.deleteSelection())}>Delete</MenuAction>
          </div>
        </>
      )}
      {overlapTip && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 w-56 min-w-44 overflow-y-auto rounded-control border border-line-strong bg-panel px-3 py-2 text-xs text-content shadow-pop"
          style={{
            left: Math.max(8, Math.min(overlapTip.x + 12, (canvasRef.current?.clientWidth ?? 0) - 232)),
            top: Math.max(8, Math.min(overlapTip.y + 12, (canvasRef.current?.clientHeight ?? 0) - 168)),
            maxWidth: "calc(100% - 16px)",
            maxHeight: "calc(100% - 16px)",
          }}
        >
          <p className="mb-1 font-semibold">Overlapping notes</p>
          {overlapTip.notes.slice(0, 5).map((note) => (
            <p key={note.id} className="truncate">
              {pitchName(note.pitch)} · {displayName(note.instrument)}
            </p>
          ))}
          {overlapTip.notes.length > 5 && (
            <p className="mt-1 text-muted">and {overlapTip.notes.length - 5} more</p>
          )}
        </div>
      )}
    </section>
  );
}

function MenuGroup(props: { title: string; children: React.ReactNode }) {
  return (
    <details className="group border-b border-line last:border-0">
      <summary
        role="menuitem"
        className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-control px-2.5 py-2 text-[13px] font-medium text-content hover:bg-raised"
      >
        {props.title}
        <ChevronRight size={14} className="shrink-0 text-muted transition-transform group-open:rotate-90" />
      </summary>
      <div className="mb-1 ml-2 border-l border-line pl-1">{props.children}</div>
    </details>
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
