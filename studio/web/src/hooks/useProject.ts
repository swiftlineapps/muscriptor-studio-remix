import { useEffect, useRef, useState, type RefObject } from "react";
import {
  api,
  type Analysis,
  type ChosenKey,
  type CustomInstrument,
  type Fretboard,
  type ProjectDoc,
  type ProjectNote,
  type SoundFontReference,
} from "../api";
import type { AudioEngine } from "../audio";
import { instrumentColor, resetInstrumentColors } from "../colors";
import type { RetranscribeRequest } from "../components/RetranscribeDialog";
import { Autosaver, type SaveState } from "../editor/autosave";
import { replacedSpan, replaceRange } from "../editor/gestures";
import { NoteStore } from "../editor/noteStore";
import { RollEditor } from "../editor/rollEditor";
import { normalizeProject } from "../editor/tracks";
import { rangeCorrectionPatch, type RangeCorrection } from "../editor/instrumentRanges";
import { previewSongTranspose, transposeKey } from "../editor/songTranspose";
import { metronomeClicks } from "../metronome";
import type { BeatGrid, PianoRoll } from "../pianoroll";
import type { ProgressEstimator } from "../progress";
import { useProjectTranscription } from "./useProjectTranscription";

export type Phase = "loading" | "idle" | "transcribing" | "ready";
export type Range = { start: number; end: number };

/** After an edit, wait this long for the next one before renaming chords. */
const ANALYSIS_DELAY_MS = 600;

/** Stored notes, moved onto the beats as the roll and audio show them. */
function displayNotes(stored: ProjectNote[], grid: BeatGrid | null) {
  const delay = grid?.onset_delay ?? 0;
  return stored.map((n) => ({
    id: n.id,
    instrument: n.instrument,
    velocity: n.velocity,
    pitch: n.pitch,
    start: n.start - delay,
    end: n.end - delay,
  }));
}

/** The beat grid with the user's meter, if they chose one. */
export function gridWithMeter(doc: ProjectDoc | null): BeatGrid | null {
  const grid = doc?.beat_grid ?? null;
  return grid && doc?.meter ? { ...grid, beats_per_bar: doc.meter } : grid;
}

export function gridForMeter(
  grid: BeatGrid | null,
  meter: number | null,
): BeatGrid {
  const base = grid ?? {
    bpm: 120,
    beats_per_bar: 4,
    first_downbeat: 0,
    onset_delay: 0,
    steady: true,
    beats: null,
  };
  return {
    ...base,
    beats_per_bar: meter ?? (grid ? grid.beats_per_bar : 4),
  };
}

export function gridForTempo(
  grid: BeatGrid | null,
  meter: number | null,
  bpm: number,
): BeatGrid {
  return {
    ...gridForMeter(grid, meter),
    bpm,
    steady: true,
    beats: null,
  };
}

/** One project: loading it, transcribing it, its notes, and keeping it saved. */
export function useProject(deps: {
  id: string;
  audio: AudioEngine;
  rollRef: RefObject<PianoRoll | null>;
  progress: ProgressEstimator;
  onRedraw: () => void;
}) {
  const { id, audio, rollRef, progress, onRedraw } = deps;
  const fileRef = useRef<File | null>(null);
  const docRef = useRef<ProjectDoc | null>(null);
  const storeRef = useRef<NoteStore | null>(null);
  const editorRef = useRef<RollEditor | null>(null);
  const saverRef = useRef<Autosaver | null>(null);
  const analysisTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analysisRun = useRef(0);
  const mounted = useRef(true);

  const [doc, setDocState] = useState<ProjectDoc | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [background, setBackground] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [liveNames, setLiveNames] = useState<string[]>([]);
  const [stopping, setStopping] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [notes, setNotes] = useState<ProjectNote[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");

  const setDoc = (next: ProjectDoc) => {
    docRef.current = next;
    setDocState(next);
  };

  const { transcribe, abort, stop } = useProjectTranscription({
    audio,
    rollRef,
    progress,
    onBusy: () => setNotice("The server is busy. Trying again shortly."),
    onAccepted: () => setNotice(null),
    onInstrument: (name) => setLiveNames((names) => [...names, name]),
  });

  /** Make the roll and playback show the store's notes, on the project's bars. */
  function syncNotes(store: NoteStore) {
    const current = docRef.current;
    const shown = displayNotes(store.notes, current?.beat_grid ?? null);
    const last = shown.reduce((end, n) => Math.max(end, n.end), 0);
    rollRef.current?.setNotes(shown);
    const routes = Object.fromEntries(
      store.tracks.flatMap((track) => {
        const definition = current?.customInstruments?.find(
          (instrument) => instrument.id === track.customInstrumentId,
        );
        if (!definition) return [];
        const bankOffset = current?.soundfonts?.find(
          (soundfont) => soundfont.id === definition.soundfontId,
        )?.bankOffset ?? 0;
        return [[track.instrument, { ...definition, bankOffset }]];
      }),
    );
    audio.setCustomInstrumentRoutes(routes);
    audio.replaceNotes(
      shown,
      last > 0 ? last + 0.3 : null,
      metronomeClicks(gridWithMeter(current), Math.max(audio.duration, last)),
    );
    setNotes(store.notes);
  }

  /** Name the key and chords of the notes as they stand, once edits pause. */
  function scheduleAnalysis(wait: number) {
    if (analysisTimer.current !== null) clearTimeout(analysisTimer.current);
    analysisTimer.current = setTimeout(async () => {
      analysisTimer.current = null;
      const store = storeRef.current;
      const current = docRef.current;
      if (!store || !current) return;
      const run = ++analysisRun.current;
      try {
        const result = await api.analysis(store.notes, current.beat_grid, current.key ?? null);
        if (run !== analysisRun.current || !mounted.current) return;
        setAnalysis(result);
        rollRef.current?.setChords(result.chords);
        editorRef.current?.setScale(result.key?.scale ?? null);
      } catch {
        // Names are a help, not the work: keep showing the last ones.
      }
    }, wait);
  }

  /** Change project details, and save them with the notes. */
  function updateDoc(patch: Partial<ProjectDoc>) {
    const current = docRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    setDoc(next);
    if ("beat_grid" in patch || "meter" in patch) {
      rollRef.current?.setGridLines(gridWithMeter(next));
      editorRef.current?.setGrid(next.beat_grid);
      if (storeRef.current) syncNotes(storeRef.current);
    }
    saverRef.current?.changed();
  }

  function renameProject(name: string): boolean {
    const current = docRef.current;
    const next = name.trim().slice(0, 160);
    if (!current || !next || next === current.name) return false;
    updateDoc({ name: next });
    return true;
  }

  /** Earliest first, as the instruments arrive during a live transcription. */
  function assignColors(stored: ProjectNote[]) {
    [...stored].sort((a, b) => a.start - b.start).forEach((n) => instrumentColor(n.instrument));
  }

  /** Start editing `saved`: one store, followed by the roll and playback. */
  function showProject(saved: ProjectDoc) {
    const project = normalizeProject(saved);
    setDoc(project);
    assignColors(project.notes);
    const store = new NoteStore(project.notes, project.tracks);
    storeRef.current = store;
    rollRef.current?.setGridLines(gridWithMeter(project));
    syncNotes(store);
    // A live transcription leaves the view at its end.
    rollRef.current?.showStart();
    const editor = new RollEditor(store, rollRef.current!, audio, onRedraw);
    editor.setGrid(project.beat_grid);
    editorRef.current = editor;
    saverRef.current?.close();
    const saver = new Autosaver(
      () => api.saveProject({ ...docRef.current!, notes: store.notes }),
      setSaveState,
    );
    saverRef.current = saver;
    store.subscribe(() => {
      const tracks = store.tracks;
      setDoc({
        ...docRef.current!,
        tracks,
        trackVolumes: Object.fromEntries(tracks.map((track) => [track.instrument, track.volume])),
      });
      syncNotes(store);
      editor.rebuild();
      saver.changed();
      scheduleAnalysis(ANALYSIS_DELAY_MS);
    });
    scheduleAnalysis(0);
  }

  async function transcribeProject(project: ProjectDoc, file: File, hints: string[]) {
    const current = { ...project, hints };
    setDoc(current);
    setPhase("transcribing");
    setStopping(false);
    setError(null);
    setLiveNames([]);
    try {
      await api.ensureModel(current, () =>
        setNotice(`Loading the ${current.model} model. This can take a minute.`),
      );
      setNotice(null);
      await api.saveProject({ ...current, status: "transcribing" });
      const outcome = await transcribe(file, hints);
      if (!outcome) {
        await api.saveProject({ ...current, status: "created" });
        return;
      }
      const { notes: found, stopped } = outcome;
      if (stopped && found.length === 0) {
        await api.saveProject({ ...current, status: "created" });
        rollRef.current?.clear();
        setPhase("idle");
        return;
      }
      let beatGrid = outcome.beatGrid;
      if (stopped) {
        setNotice("Finding the beats");
        beatGrid = await api.beatGrid(current.id, found.map((n) => n.start));
        setNotice(null);
      }
      const saved = await api.saveProject({
        ...current,
        status: stopped ? "partial" : "completed",
        notes: found,
        beat_grid: beatGrid,
      });
      // Stopped, then left: the work is saved, but the audio engine and the
      // screen now belong to someone else.
      if (!mounted.current) return;
      setDoc(saved);
      showProject(saved);
      setPhase("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("idle");
    } finally {
      setStopping(false);
    }
  }

  /** Empty the roll and playback, to watch a whole song arrive like the first time. */
  function startOver() {
    if (analysisTimer.current !== null) clearTimeout(analysisTimer.current);
    analysisTimer.current = null;
    analysisRun.current++;
    setAnalysis(null);
    setNotes([]);
    setLiveNames([]);
    resetInstrumentColors();
    rollRef.current?.clear();
    rollRef.current?.setChords([]);
    audio.replaceNotes([], null, []);
    audio.stop();
    setPhase("transcribing");
  }

  /** After `startOver`: show the store's notes, the new ones or those from before. */
  function finishOver(store: NoteStore, replaced: boolean) {
    if (!replaced) {
      resetInstrumentColors();
      assignColors(store.notes);
    }
    rollRef.current?.setGridLines(gridWithMeter(docRef.current));
    syncNotes(store);
    rollRef.current?.showStart();
    scheduleAnalysis(0);
    setPhase("ready");
  }

  /**
   * Transcribe again, then swap the notes as one undo step. A failure keeps the
   * notes. The whole song is shown arriving; a range runs out of sight.
   */
  async function retranscribe(target: Range | null, { hints, model }: RetranscribeRequest) {
    const current = docRef.current;
    const store = storeRef.current;
    if (!current || !store) return;
    const whole = target === null;
    let replaced = false;
    if (whole) startOver();
    else setBackground(true);
    setStopping(false);
    setError(null);
    try {
      await api.ensureModel({ ...current, hints, model }, () =>
        setNotice(`Loading the ${model} model. This can take a minute.`),
      );
      setNotice(null);
      const delay = current.beat_grid?.onset_delay ?? 0;
      const file = target ? await api.audioRange(current.id, target) : fileRef.current!;
      // The bars stay: it's the same recording.
      const outcome = await transcribe(file, hints, { live: whole, detectTempo: false });
      if (!outcome || !mounted.current) return;
      const retimed = outcome.notes
        .map((n) => ({
          ...n,
          start: n.start + (target?.start ?? 0),
          end: n.end + (target?.start ?? 0),
        }))
        .filter((n) => !target || n.start < target.end + delay);
      const prepared = normalizeProject({ ...current, notes: retimed, tracks: store.tracks });
      const found = prepared.notes;
      if (outcome.stopped && found.length === 0) return;
      const { from, to } = replacedSpan(found, target, delay, outcome.stopped);
      const knownTracks = new Set(store.tracks.map((track) => track.id));
      store.apply({
        ...replaceRange(store.notes, found, from, to),
        addTrack: (prepared.tracks ?? []).filter((track) => !knownTracks.has(track.id)),
      });
      replaced = true;
      // Only now: a run that failed leaves the project as it was.
      updateDoc({ hints, model });
      // Don't make this much work wait for the autosave delay.
      void saverRef.current?.flush();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (whole && mounted.current) finishOver(store, replaced);
      setBackground(false);
      setStopping(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    resetInstrumentColors();
    audio.reset();
    rollRef.current?.clear();
    (async () => {
      try {
        const loaded = await api.getProject(id);
        // Only the Library's order depends on this.
        api.markOpened(id).catch(() => {});
        const file = loaded.audio_file ? await api.audioFile(loaded) : null;
        if (cancelled) return;
        fileRef.current = file;
        setDoc(loaded);
        if (file) {
          // Awaited: the metronome runs to the end of the audio.
          await audio.loadWav(file).catch(() => {});
        }
        if (cancelled) return;
        if (loaded.status === "completed" || loaded.status === "partial") {
          showProject(loaded);
          setPhase("ready");
        } else {
          setPhase("idle");
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
      mounted.current = false;
      if (analysisTimer.current !== null) clearTimeout(analysisTimer.current);
      abort();
      audio.reset();
      saverRef.current?.close();
      saverRef.current = null;
    };
    // The functions above read refs and props stable for this keyed screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, audio]);

  const chooseKey = (key: ChosenKey | null) => {
    updateDoc({ key });
    scheduleAnalysis(0);
  };

  /** Rebar the roll and metronome. Notes and their times stay as they are. */
  const chooseMeter = (meter: number | null) => {
    const current = docRef.current;
    if (!current) return;
    updateDoc({
      meter,
      beat_grid: gridForMeter(current.beat_grid, meter),
    });
  };

  const chooseTempo = (bpm: number) => {
    const current = docRef.current;
    if (!current || !Number.isFinite(bpm) || bpm < 1 || bpm > 1000) return;
    updateDoc({
      beat_grid: gridForTempo(current.beat_grid, current.meter ?? null, bpm),
      tempo_map: [{ beat: 0, bpm }],
    });
  };

  /** Tab and chord diagram choices. The score follows; notes stay as they are. */
  const chooseFretboard = (fretboard: Fretboard | null) => {
    updateDoc({ fretboard });
  };

  const addCustomInstrument = (instrument: CustomInstrument, soundfont: SoundFontReference) => {
    const current = docRef.current;
    if (!current) return;
    updateDoc({
      customInstruments: [...(current.customInstruments ?? []), instrument],
      soundfonts: [...(current.soundfonts ?? []), soundfont],
    });
  };

  const setTrackVolume = (identity: string, value: number) => {
    const store = storeRef.current;
    const track = store?.tracks.find((candidate) => candidate.id === identity || candidate.instrument === identity);
    if (!store || !track) return;
    const volume = Math.max(0, Math.min(127, Math.round(value)));
    if (track.volume === volume) return;
    store.apply({ updateTrack: [{ before: track, after: { ...track, volume } }] });
  };

  const setTrackRange = (
    identity: string,
    range: { low: number | null; high: number | null },
  ): boolean => {
    const store = storeRef.current;
    const track = store?.tracks.find((candidate) => candidate.id === identity);
    if (!store || !track || (range.low !== null && range.high !== null && range.low > range.high)) {
      return false;
    }
    if (track.rangeLow === range.low && track.rangeHigh === range.high) return true;
    store.apply({
      updateTrack: [
        { before: track, after: { ...track, rangeLow: range.low, rangeHigh: range.high } },
      ],
    });
    return true;
  };

  const transposeSong = (semitones: number) => {
    const store = storeRef.current;
    const current = docRef.current;
    if (!store || !current) return null;
    const preview = previewSongTranspose(store.notes, store.tracks, semitones);
    if (preview.invalidPitches.length || preview.changed === 0) return preview;
    const beforeKey = current.key ?? null;
    const afterKey = beforeKey ? transposeKey(beforeKey, semitones) : beforeKey;
    const effect = {
      undo: () => updateDoc({ key: beforeKey }),
      redo: () => updateDoc({ key: afterKey }),
    };
    store.apply({
      ...preview.patch,
      effect,
    });
    effect.redo();
    return preview;
  };

  const applyRangeCorrections = (corrections: RangeCorrection[]): boolean => {
    const patch = rangeCorrectionPatch(corrections);
    if (!patch.update?.length || !storeRef.current) return false;
    storeRef.current.apply(patch);
    return true;
  };

  /** Point the tab at another track, if it is on `from` now. Null means no tab. */
  const moveTab = (from: string | null, to: string | null) => {
    const fretboard = docRef.current?.fretboard;
    if ((fretboard?.tab ?? null) === from && fretboard) updateDoc({ fretboard: { ...fretboard, tab: to } });
  };

  const mergeTransferredMetadata = (
    customInstruments: NonNullable<ProjectDoc["customInstruments"]>,
    soundfonts: NonNullable<ProjectDoc["soundfonts"]>,
  ) => {
    const current = docRef.current;
    if (!current) return;
    updateDoc({
      customInstruments: [
        ...(current.customInstruments ?? []),
        ...customInstruments.filter((item) => !current.customInstruments?.some((existing) => existing.id === item.id)),
      ],
      soundfonts: [
        ...(current.soundfonts ?? []),
        ...soundfonts.filter((item) => !current.soundfonts?.some((existing) => existing.id === item.id)),
      ],
    });
  };

  const removeTransferredMetadata = (customIds: Set<string>, soundfontIds: Set<string>) => {
    const current = docRef.current;
    if (!current) return;
    updateDoc({
      customInstruments: (current.customInstruments ?? []).filter((item) => !customIds.has(item.id)),
      soundfonts: (current.soundfonts ?? []).filter((item) => !soundfontIds.has(item.id)),
    });
  };

  /** Save a list of instruments for a project still waiting to be transcribed. */
  const saveHints = (hints: string[]) => {
    const next = { ...docRef.current!, hints };
    setDoc(next);
    api.saveProject(next).catch(() => {});
  };

  return {
    doc,
    updateDoc,
    phase,
    working: phase === "transcribing" || background,
    notes,
    liveNames,
    analysis,
    saveState,
    error,
    notice,
    stopping,
    file: fileRef,
    store: storeRef,
    editor: editorRef,
    transcribeProject,
    retranscribe,
    chooseKey,
    chooseMeter,
    chooseTempo,
    chooseFretboard,
    addCustomInstrument,
    setTrackVolume,
    setTrackRange,
    transposeSong,
    applyRangeCorrections,
    moveTab,
    renameProject,
    mergeTransferredMetadata,
    removeTransferredMetadata,
    saveHints,
    stop() {
      setStopping(true);
      stop();
    },
  };
}
