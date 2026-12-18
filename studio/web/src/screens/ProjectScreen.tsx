import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type ChosenKey, type ImportedMusicXmlPart, type ProjectDoc, type ProjectNote, type ProjectTrack } from "../api";
import type { AudioEngine } from "../audio";
import { ExportPanel } from "../components/ExportPanel";
import { InstrumentAnalysisDialog } from "../components/InstrumentAnalysisDialog";
import { CleanupDialog } from "../components/CleanupDialog";
import { CustomInstrumentDialog } from "../components/CustomInstrumentDialog";
import { InstrumentRangeDialog } from "../components/InstrumentRangeDialog";
import { InstrumentDialog } from "../components/InstrumentDialog";
import { MusicXmlImportDialog } from "../components/MusicXmlImportDialog";
import { TrackTransferDialog } from "../components/TrackTransferDialog";
import { InstrumentPanel } from "../components/Instruments";
import { PianoRollCanvas } from "../components/PianoRollCanvas";
import { RetranscribeDialog } from "../components/RetranscribeDialog";
import { ScoreView } from "../components/ScoreView";
import { SongTransposeDialog } from "../components/SongTransposeDialog";
import { RollScrollbar } from "../components/RollScrollbar";
import { EditControls, RollToolbar } from "../components/Toolbar";
import { TopBar } from "../components/TopBar";
import { TranscribeBar } from "../components/TranscribeBar";
import { Transport, type ProjectView } from "../components/Transport";
import {
  canChangeInstrument,
  changeInstrument,
  independentInstrument,
  movedFlag,
  restoredFlag,
} from "../editor/changeInstrument";
import { NO_GRID_BEAT, splitGuess } from "../editor/splitTrack";
import { useEditorKeys } from "../hooks/useEditorKeys";
import { gridWithMeter, useProject, type Range } from "../hooks/useProject";
import { useRollFrame } from "../hooks/useRollFrame";
import {
  DEFAULT_DISPLAY,
  type GridDisplay,
  type PianoRoll,
} from "../pianoroll";
import { upcomingColor } from "../colors";
import { displayName, nextTrackName } from "../instruments";
import {
  customInstrumentIdFromTarget,
  customTrackInstrument,
} from "../customInstruments";
import { ProgressEstimator } from "../progress";
import { audibleNotes } from "../score";
import { defaultInstrumentRange, notesOutOfRange } from "../editor/instrumentRanges";
import { notesExceedingPolyphony } from "../editor/polyphony";
import { createChordTrack } from "../editor/chordTrack";
import { deleteTrackPatch, separateTrackPatch } from "../editor/trackOperations";
import { stringTuningForTrack } from "../editor/stringTuning";
import type { SeparationResult } from "../editor/voiceSeparation";
import {
  musicXmlBeatGrid,
  prepareMusicXmlImport,
  type MusicXmlImportSettings,
} from "../editor/musicXmlImport";
import { prepareTrackImport, type NativeTrackFile } from "../editor/trackFile";

const DISPLAY_KEY = "studio.display";
const VIEW_KEY = "studio.view";

function loadView(): ProjectView {
  try {
    return sessionStorage.getItem(VIEW_KEY) === "score" ? "score" : "roll";
  } catch {
    return "roll";
  }
}

function loadDisplay(): GridDisplay {
  try {
    return {
      ...DEFAULT_DISPLAY,
      ...JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? "{}"),
    };
  } catch {
    return DEFAULT_DISPLAY;
  }
}

const toggled = (set: Set<string>, name: string) => {
  const next = new Set(set);
  if (!next.delete(name)) next.add(name);
  return next;
};

const withName = (set: Set<string>, name: string, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(name);
  else next.delete(name);
  return next;
};

export function ProjectScreen({
  id,
  audio,
}: {
  id: string;
  audio: AudioEngine;
}) {
  const rollRef = useRef<PianoRoll | null>(null);
  const progressRef = useRef<ProgressEstimator | null>(null);
  const progress = (progressRef.current ??= new ProgressEstimator());
  const fillRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);

  // Bumped when the editor's selection or history changes, to redraw the toolbar.
  const [, setEditTick] = useState(0);
  const project = useProject({
    id,
    audio,
    rollRef,
    progress,
    onRedraw: () => setEditTick((t) => t + 1),
  });
  const {
    doc,
    phase,
    working,
    notes,
    liveNames,
    analysis,
    saveState,
    error,
    notice,
  } = project;
  const editorRef = project.editor;
  const [chordTrackBusy, setChordTrackBusy] = useState(false);
  const [chordTrackError, setChordTrackError] = useState<string | null>(null);
  const [playbackWarning, setPlaybackWarning] = useState<string | null>(null);
  const [validationWarning, setValidationWarning] = useState<string | null>(null);

  useEffect(() => {
    audio.setSoundfontErrorHandler((id, message) => {
      const name = doc?.soundfonts?.find((soundfont) => soundfont.id === id)?.name ?? "Custom SoundFont";
      setPlaybackWarning(`${name} is unavailable; using its General MIDI fallback. ${message}`);
    });
    return () => audio.setSoundfontErrorHandler(null);
  }, [audio, doc?.soundfonts]);

  const [muted, setMuted] = useState<Set<string>>(new Set());
  const [chosenSolo, setSolo] = useState<Set<string>>(new Set());
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [display, setDisplay] = useState(loadDisplay);
  const [editing, setEditing] = useState(false);
  const [snap, setSnap] = useState(true);
  const [scaleLock, setScaleLock] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [userScrolled, setUserScrolled] = useState(false);
  const [range, setRange] = useState<Range | null>(null);
  const [loopOn, setLoopOn] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showMusicXmlImport, setShowMusicXmlImport] = useState(false);
  const [showTrackTransfer, setShowTrackTransfer] = useState(false);
  const [showTranspose, setShowTranspose] = useState(false);
  const [showRanges, setShowRanges] = useState(false);
  const [analysisTrackId, setAnalysisTrackId] = useState<string | null>(null);
  const [showCleanup, setShowCleanup] = useState(false);
  const [showCustomInstrument, setShowCustomInstrument] = useState(false);
  const [redo, setRedo] = useState<"all" | "range" | null>(null);
  const [chosenView, setChosenView] = useState(loadView);
  // Live notes arrive on the roll, so the score waits for the finished project.
  const view: ProjectView = phase === "ready" ? chosenView : "roll";

  const chooseView = (next: ProjectView) => {
    setChosenView(next);
    try {
      sessionStorage.setItem(VIEW_KEY, next);
    } catch {
      // A remembered tab is a convenience.
    }
    // The roll's editing keys must not change notes nobody can see.
    if (next === "score") {
      setEditing(false);
      editorRef.current?.setEnabled(false);
    }
  };

  // The key the transport shows, so the score and sheet music use it too.
  const detectedKey = analysis?.key ?? null;
  const keyInUse = useMemo<ChosenKey | null>(
    () =>
      doc?.key ??
      (detectedKey
        ? { tonic: detectedKey.tonic, mode: detectedKey.mode as ChosenKey["mode"] }
        : null),
    // By value: each analysis result is a new object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc?.key, detectedKey?.tonic, detectedKey?.mode],
  );

  const names = useMemo(
    () => [
      ...new Set([
        ...(notes.length ? notes.map((note) => note.instrument) : liveNames),
        ...(doc?.tracks ?? []).map((track) => track.instrument),
      ]),
    ],
    [doc?.tracks, notes, liveNames],
  );
  const trackIds = useMemo(
    () => Object.fromEntries((doc?.tracks ?? []).map((track) => [track.instrument, track.id])),
    [doc?.tracks],
  );
  const trackLabels = useMemo(
    () => Object.fromEntries((doc?.tracks ?? []).map((track) => [track.instrument, track.name])),
    [doc?.tracks],
  );
  // A solo on a track that's gone would silence the rest, with no button left
  // to end it. It comes back if an undo brings the track back.
  const solo = useMemo(
    () => new Set([...chosenSolo].filter((name) => names.includes(name))),
    [chosenSolo, names],
  );

  useEffect(() => {
    setVolumes(
      Object.fromEntries(
        (doc?.tracks ?? []).map((track) => [
          track.instrument,
          track.volume ?? doc?.trackVolumes?.[track.instrument] ?? 127,
        ]),
      ),
    );
  }, [doc?.id, doc?.tracks]);

  useEffect(() => {
    setMuted(new Set((doc?.tracks ?? []).filter((track) => track.muted).map((track) => track.instrument)));
    setSolo(new Set());
  }, [doc?.id]);

  // The score shows what playback lets through.
  const scoreNotes = useMemo(() => audibleNotes(notes, muted, solo), [notes, muted, solo]);
  const outOfRangeIds = useMemo(
    () => new Set(notesOutOfRange(notes, doc?.tracks ?? []).map((note) => note.id)),
    [notes, doc?.tracks],
  );
  useEffect(() => {
    rollRef.current?.setOutOfRangeNotes(outOfRangeIds);
  }, [outOfRangeIds]);
  // Tracks that can take tab: pitched ones in the score, most notes first.
  const tabTracks = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of scoreNotes) {
      if (canChangeInstrument(n.instrument)) counts.set(n.instrument, (counts.get(n.instrument) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  }, [scoreNotes]);

  const rollHiddenRef = useRef(false);
  rollHiddenRef.current = view === "score";
  const transcribingRef = useRef(false);
  transcribingRef.current = phase === "transcribing";
  useRollFrame({
    audio,
    rollRef,
    progress,
    fillRef,
    labelRef,
    transcribingRef,
    hiddenRef: rollHiddenRef,
    onFollowResumed: () => setUserScrolled(false),
  });
  const hasRange = range !== null;
  const toggleLoop = useCallback(() => {
    if (hasRange) setLoopOn((on) => !on);
  }, [hasRange]);
  useEditorKeys(audio, editorRef, toggleLoop);

  const looping = loopOn && hasRange;
  useEffect(() => {
    audio.setLoop(looping ? range : null);
    rollRef.current?.setLooping(looping);
  }, [audio, looping, range]);

  // A solo silences everything else. Mutes come back when it ends.
  useEffect(() => {
    for (const name of names) {
      const silent = solo.size > 0 ? !solo.has(name) : muted.has(name);
      audio.setInstrumentMuted(name, silent);
      audio.setInstrumentVolume(name, volumes[name] ?? 127);
      rollRef.current?.setInstrumentMuted(name, silent);
    }
  }, [audio, names, muted, solo, volumes]);

  useEffect(() => {
    rollRef.current?.setDisplay(display);
    try {
      localStorage.setItem(DISPLAY_KEY, JSON.stringify(display));
    } catch {
      // A remembered preference is a convenience.
    }
  }, [display]);

  // Stay in key shows the key on the pitch rows, whichever key is in use.
  const inKey = editing && scaleLock && !working ? analysis?.key : null;
  useEffect(() => {
    rollRef.current?.setKeyLanes(inKey ?? null);
  }, [inKey]);

  const startRetranscribing = (
    request: Parameters<typeof project.retranscribe>[1],
  ) => {
    const target = redo === "range" ? range : null;
    setLoopOn(false);
    editorRef.current?.setEnabled(false);
    setEditing(false);
    setRedo(null);
    if (!target) {
      // Starting over. These names are about to go, so unmute them while known.
      for (const name of names) {
        audio.setInstrumentMuted(name, false);
        rollRef.current?.setInstrumentMuted(name, false);
      }
      setMuted(new Set());
      setSolo(new Set());
      setActive(null);
      setUserScrolled(false);
      setRange(null);
      rollRef.current?.setRange(null);
    }
    void project.retranscribe(target, request);
  };

  // A track becomes another instrument: its sound, colour and exported name.
  const changeTrack = (from: string, to: string) => {
    const store = project.store.current;
    if (!store) return;
    const sourceTrack = store.tracks.find((track) => track.instrument === from);
    const customId = customInstrumentIdFromTarget(to);
    const customInstrument = customId
      ? doc?.customInstruments?.find((instrument) => instrument.id === customId)
      : undefined;
    if (customId && (!customInstrument || sourceTrack?.customInstrumentId === customId)) return;
    const requestedInstrument = customInstrument ? customTrackInstrument(customInstrument.id) : to;
    const targetInstrument = independentInstrument(requestedInstrument, store.tracks, sourceTrack?.id);
    if (sourceTrack?.instrument === targetInstrument) return;
    const customTrackCount = customInstrument
      ? store.tracks.filter((track) => track.customInstrumentId === customInstrument.id && track.id !== sourceTrack?.id).length
      : 0;
    const targetName = customInstrument
      ? `${customInstrument.name}${customTrackCount ? ` ${customTrackCount + 1}` : ""}`
      : displayName(targetInstrument);
    const wasMuted = muted.has(from);
    const wasSolo = solo.has(from);
    const hadTab = doc?.fretboard?.tab === from;
    const sourceDefaultRange = defaultInstrumentRange(from);
    const targetDefaultRange = defaultInstrumentRange(targetInstrument);
    const keepDefaultRange =
      sourceTrack &&
      sourceDefaultRange &&
      sourceTrack.rangeLow === sourceDefaultRange.low &&
      sourceTrack.rangeHigh === sourceDefaultRange.high;
    // Mutes, solos and the tab follow the track, and come back with an undo.
    const forward = () => {
      setMuted((m) => movedFlag(m, from, targetInstrument));
      setSolo((s) => movedFlag(s, from, targetInstrument));
      if (hadTab) project.moveTab(from, targetInstrument);
    };
    store.apply({
      ...changeInstrument(store.notes, from, targetInstrument),
      ...(sourceTrack
        ? {
            updateTrack: [
              {
                before: sourceTrack,
                after: (() => {
                  const { customInstrumentId: _oldCustomId, ...withoutCustom } = sourceTrack;
                  return {
                    ...withoutCustom,
                    name: targetName,
                    instrument: targetInstrument,
                    ...(customInstrument ? { customInstrumentId: customInstrument.id } : {}),
                    rangeLow: customInstrument
                      ? customInstrument.rangeLow
                      : keepDefaultRange
                        ? targetDefaultRange?.low ?? null
                        : sourceTrack.rangeLow,
                    rangeHigh: customInstrument
                      ? customInstrument.rangeHigh
                      : keepDefaultRange
                        ? targetDefaultRange?.high ?? null
                        : sourceTrack.rangeHigh,
                  };
                })(),
              },
            ],
          }
        : {}),
      effect: {
        redo: forward,
        undo: () => {
          setMuted((m) => restoredFlag(m, from, targetInstrument, wasMuted));
          setSolo((s) => restoredFlag(s, from, targetInstrument, wasSolo));
          if (hadTab) project.moveTab(targetInstrument, from);
        },
      },
    });
    forward();
    if (active === from) {
      setActive(targetInstrument);
      editorRef.current?.setActive(targetInstrument);
    }
  };

  const addBlankTrack = (instrument: string) => {
    const store = project.store.current;
    if (!store) return;
    const targetInstrument = independentInstrument(instrument, store.tracks);
    const range = defaultInstrumentRange(targetInstrument);
    const track: ProjectTrack = {
      id: crypto.randomUUID(),
      name: displayName(targetInstrument),
      instrument: targetInstrument,
      volume: 127,
      rangeLow: range?.low ?? null,
      rangeHigh: range?.high ?? null,
    };
    store.apply({ addTrack: [track] });
    setActive(targetInstrument);
    editorRef.current?.setActive(targetInstrument);
  };

  const deleteTrack = (trackId: string) => {
    const store = project.store.current;
    const track = store?.getTrack(trackId);
    if (!store || !track) return;
    const wasMuted = muted.has(track.instrument);
    const wasSolo = solo.has(track.instrument);
    const hadTab = doc?.fretboard?.tab === track.instrument;
    const nextActive = store.tracks.find((candidate) => candidate.id !== track.id)?.instrument ?? null;
    const forward = () => {
      setMuted((current) => withName(current, track.instrument, false));
      setSolo((current) => withName(current, track.instrument, false));
      if (hadTab) project.moveTab(track.instrument, null);
    };
    store.apply({
      ...deleteTrackPatch(store.notes, track),
      effect: {
        redo: forward,
        undo: () => {
          setMuted((current) => withName(current, track.instrument, wasMuted));
          setSolo((current) => withName(current, track.instrument, wasSolo));
          if (hadTab) project.moveTab(null, track.instrument);
        },
      },
    });
    forward();
    if (active === track.instrument) {
      setActive(nextActive);
      editorRef.current?.setActive(nextActive);
    }
  };

  const addChordTrack = async () => {
    const store = project.store.current;
    const current = doc;
    if (!store || !current) return;
    const sourceNotes = store.notes;
    setChordTrackBusy(true);
    setChordTrackError(null);
    try {
      const result = await api.analysis(sourceNotes, current.beat_grid, current.key ?? null);
      if (project.store.current !== store || store.notes !== sourceNotes) {
        setChordTrackError("The notes changed during chord analysis. Try adding the chord track again.");
        return;
      }
      const { track, notes: chordNotes } = createChordTrack(
        result.chords,
        current.beat_grid?.onset_delay ?? 0,
        store.tracks,
      );
      if (chordNotes.length === 0) {
        setChordTrackError("No song-wide chords could be identified for a chord track.");
        return;
      }
      setVolumes((currentVolumes) => ({ ...currentVolumes, [track.instrument]: track.volume }));
      audio.setInstrumentVolume(track.instrument, track.volume);
      store.apply({ add: chordNotes, addTrack: [track] });
      setActive(track.instrument);
      editorRef.current?.setActive(track.instrument);
    } catch (reason) {
      setChordTrackError(
        `Couldn't create the chord track: ${reason instanceof Error ? reason.message : String(reason)}`,
      );
    } finally {
      setChordTrackBusy(false);
    }
  };

  // Mark the likely solo of the track being edited, for the user to correct.
  const startSplit = () => {
    const editor = editorRef.current;
    const store = project.store.current;
    if (!editor || !store || !active) return;
    const grid = doc?.beat_grid;
    const delay = grid?.onset_delay ?? 0;
    const guess = splitGuess(
      store.notes.filter((n) => n.instrument === active),
      grid?.bpm ? 60 / grid.bpm : NO_GRID_BEAT,
      range && { from: range.start + delay, to: range.end + delay },
    );
    const to = nextTrackName(active, names);
    editor.startSplit(to, guess, upcomingColor(to));
  };

  // The new track starts as the old one was, so a soloed track stays audible.
  const finishSplit = () => {
    const editor = editorRef.current;
    const to = editor?.splitTarget;
    if (!editor || !to || !active) return;
    const wasMuted = muted.has(active);
    const wasSolo = solo.has(active);
    const follow = (on: boolean) => {
      // Set either way: an undone track's name can come back with a later split.
      setMuted((m) => withName(m, to, on && wasMuted));
      setSolo((s) => withName(s, to, on && wasSolo));
    };
    if (editor.finishSplit({ undo: () => follow(false), redo: () => follow(true) })) follow(true);
  };

  const setTrackPolyphony = (trackId: string, value: number | null) => {
    const store = project.store.current;
    const track = store?.getTrack(trackId);
    if (!store || !track || track.maxPolyphony === value) return;
    store.apply({
      updateTrack: [{
        before: track,
        after: { ...track, maxPolyphony: value },
      }],
    });
  };

  const selectExcessiveNotes = (trackId: string) => {
    const store = project.store.current;
    if (!store) return;
    editorRef.current?.selectNotes(
      notesExceedingPolyphony(store.notes, store.tracks, doc?.customInstruments ?? [], trackId)
        .map((note) => note.id),
    );
  };

  const selectUnplayableNotes = async (trackId: string) => {
    const store = project.store.current;
    const track = store?.getTrack(trackId);
    if (!doc || !store || !track) return;
    const tuning = stringTuningForTrack(track, doc);
    if (!tuning) {
      setValidationWarning(`${track.name} has no supported string tuning for playability checks.`);
      return;
    }
    setValidationWarning(null);
    try {
      const report = await api.stringPlayability(
        [{ id: track.id, tuning: tuning.tuning, capo: tuning.capo, fret_count: tuning.fretCount }],
        store.notes
          .filter((note) => (note.trackId ?? note.instrument) === track.id)
          .map((note) => ({
            id: note.id,
            track_id: track.id,
            pitch: note.pitch,
            start: note.start,
            end: note.end,
          })),
      );
      editorRef.current?.selectNotes(report.unplayable_note_ids);
      setValidationWarning(
        report.unplayable_note_ids.length
          ? `${report.unplayable_note_ids.length} notes in unplayable string combinations selected. Notes were not changed.`
          : `No unplayable string combinations found for ${track.name}.`,
      );
    } catch (reason) {
      setValidationWarning(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const applySeparation = (
    trackId: string,
    result: SeparationResult,
    destination: ProjectTrack,
    name: string,
    preserveBackup: boolean,
  ): boolean => {
    const store = project.store.current;
    const source = store?.getTrack(trackId);
    if (!store || !source) return false;
    const patch = separateTrackPatch(
      store.notes,
      store.tracks,
      source,
      result.groups,
      destination,
      name,
      preserveBackup,
    );
    if (!patch.update?.length || !patch.addTrack?.length && !patch.updateTrack?.length) return false;
    const backup = patch.addTrack?.find((track) => track.muted);
    const effect = backup
      ? {
          redo: () => setMuted((current) => withName(current, backup.instrument, true)),
          undo: () => setMuted((current) => withName(current, backup.instrument, false)),
        }
      : undefined;
    store.apply({ ...patch, effect });
    effect?.redo();
    const first = patch.updateTrack?.find((item) => item.before.id === source.id)?.after;
    if (first && active === source.instrument) {
      setActive(first.instrument);
      editorRef.current?.setActive(first.instrument);
    }
    return true;
  };

  const rangeNotes = range
    ? notes.filter((n) => {
        const t = n.start - (doc?.beat_grid?.onset_delay ?? 0);
        return t >= range.start && t < range.end;
      }).length
    : 0;

  function importMusicXml(
    parts: ImportedMusicXmlPart[],
    settings: MusicXmlImportSettings,
    embedded: NativeTrackFile | null,
  ) {
    const store = project.store.current;
    if (!doc || !store || parts.length === 0) return;
    const delay = doc.beat_grid?.onset_delay ?? 0;
    const last = Math.max(
      doc.duration ?? (doc.audio_file ? audio.duration : 0),
      ...store.notes.map((note) => note.end - delay),
    );
    const adoptSourceTiming = !doc.audio_file && store.notes.length === 0 && !doc.beat_grid;
    const endBeat = parts.reduce(
      (end, part) => part.notes.reduce((latest, note) => Math.max(latest, note.end), end),
      0,
    );
    const embeddedTracks = new Set(embedded?.tracks.map((track) => track.id) ?? []);
    const useEmbeddedParts = !!embedded && parts.every((part) =>
      part.track_id && embeddedTracks.has(part.track_id),
    );
    const embeddedSource = useEmbeddedParts ? embedded?.source : null;
    const sourceTempoMap = embeddedSource?.tempo_map ?? settings.sourceTempoMap;
    const sourceBeatsPerBar = embeddedSource?.meter ?? settings.sourceBeatsPerBar;
    const destinationGrid = adoptSourceTiming
      ? embeddedSource?.beat_grid ||
        musicXmlBeatGrid(sourceTempoMap, sourceBeatsPerBar, endBeat)
      : doc.beat_grid;
    const destinationMeter = doc.meter ??
      (adoptSourceTiming ? sourceBeatsPerBar : doc.beat_grid?.beats_per_bar ?? null);
    let imported: {
      tracks: ProjectTrack[];
      notes: ProjectNote[];
      customInstruments: NonNullable<ProjectDoc["customInstruments"]>;
      soundfonts: NonNullable<ProjectDoc["soundfonts"]>;
    };
    if (embedded && useEmbeddedParts) {
      const selectedIds = new Set(parts.map((part) => part.track_id!));
      const sourceTracks = embedded.tracks.filter((track) => selectedIds.has(track.id));
      const selectedCustomIds = new Set(
        sourceTracks.flatMap((track) => track.customInstrumentId ? [track.customInstrumentId] : []),
      );
      const selectedCustom = embedded.customInstruments.filter((item) => selectedCustomIds.has(item.id));
      const selectedSoundfontIds = new Set(
        selectedCustom.flatMap((item) => item.soundfontId ? [item.soundfontId] : []),
      );
      const sourceFile: NativeTrackFile = {
        ...embedded,
        tracks: sourceTracks,
        notes: embedded.notes.filter((note) => selectedIds.has(note.trackId ?? note.instrument)),
        customInstruments: selectedCustom,
        soundfonts: embedded.soundfonts.filter((item) => selectedSoundfontIds.has(item.id)),
      };
      const prepared = prepareTrackImport(sourceFile, {
        placement: settings.placement,
        alignment: settings.alignment,
        measure: settings.measure,
        cursorSeconds: settings.cursorSeconds,
        transpose: settings.transpose,
        destinationGrid,
        destinationMeter,
        destinationEndSeconds: Math.max(last, settings.destinationEndSeconds),
        existingCustomInstruments: doc.customInstruments ?? [],
        existingSoundfonts: doc.soundfonts ?? [],
      }, store.tracks);
      const sourcePart = new Map(parts.map((part) => [part.track_id!, part]));
      const updatedTracks = prepared.tracks.map((track, index) => {
        const source = sourceTracks[index];
        const part = sourcePart.get(source.id);
        const preference = part ? settings.partSettings[part.id] : undefined;
        const changedProgram = part && !part.drums && preference && preference.program !== part.program;
        const instrument = changedProgram
          ? `program_${preference.program}#musicxml-${track.id.replaceAll("-", "").slice(0, 10)}`
          : track.instrument;
        return {
          ...track,
          name: preference?.name.trim() || track.name,
          instrument,
          ...(changedProgram ? { customInstrumentId: undefined } : {}),
        };
      });
      const updatedById = new Map(updatedTracks.map((track) => [track.id, track]));
      imported = {
        ...prepared,
        tracks: updatedTracks,
        notes: prepared.notes.map((note) => ({
          ...note,
          instrument: updatedById.get(note.trackId ?? "")?.instrument ?? note.instrument,
        })),
      };
    } else {
      const prepared = prepareMusicXmlImport(parts, {
        ...settings,
        destinationGrid,
        destinationMeter,
        destinationEndSeconds: Math.max(last, settings.destinationEndSeconds),
      });
      imported = {
        ...prepared,
        customInstruments: [],
        soundfonts: [],
      };
    }
    if (!imported.notes.length) return;
    const sourceMetadata = {
      trackIds: imported.tracks.map((track) => track.id),
      placement: settings.placement,
      alignment: settings.alignment,
      transpose: settings.transpose,
      tempo_map: sourceTempoMap,
      time_signatures: settings.sourceTimeSignatures,
      key_signatures: settings.sourceKeySignatures,
    };
    if (useEmbeddedParts && embedded?.source.time_signatures) {
      sourceMetadata.time_signatures = embedded.source.time_signatures;
    }
    if (useEmbeddedParts && embedded?.source.key_signatures) {
      sourceMetadata.key_signatures = embedded.source.key_signatures;
    }
    const sourceTiming: Partial<ProjectDoc> | undefined = adoptSourceTiming
      ? {
          beat_grid: destinationGrid,
          meter: destinationMeter,
          key: doc.key ?? embeddedSource?.key ?? settings.sourceKey,
          tempo_map: sourceTempoMap,
          time_signatures: useEmbeddedParts
            ? embedded?.source.time_signatures ?? settings.sourceTimeSignatures
            : settings.sourceTimeSignatures,
          key_signatures: useEmbeddedParts
            ? embedded?.source.key_signatures ?? settings.sourceKeySignatures
            : settings.sourceKeySignatures,
        }
      : undefined;
    importNativeTracks(imported, sourceMetadata, sourceTiming);
    setShowMusicXmlImport(false);
  }

  function importNativeTracks(data: {
    tracks: ProjectTrack[];
    notes: ProjectNote[];
    customInstruments: NonNullable<typeof doc>["customInstruments"];
    soundfonts: NonNullable<typeof doc>["soundfonts"];
  }, sourceMetadata?: NonNullable<ProjectDoc["musicxml_imports"]>[number], sourceTiming?: Partial<ProjectDoc>) {
    const store = project.store.current;
    if (!doc || !store || !data.notes.length) return;
    const previousCustom = doc.customInstruments ?? [];
    const previousSoundfonts = doc.soundfonts ?? [];
    const previousImports = doc.musicxml_imports ?? [];
    const previousTiming: Partial<ProjectDoc> = {
      beat_grid: doc.beat_grid,
      meter: doc.meter,
      key: doc.key,
      tempo_map: doc.tempo_map,
      time_signatures: doc.time_signatures,
      key_signatures: doc.key_signatures,
      duration: doc.duration,
    };
    const nextDuration = doc.audio_file
      ? doc.duration
      : Math.max(
          doc.duration ?? 0,
          ...data.notes.map((note) => note.end - (doc.beat_grid?.onset_delay ?? 0)),
        );
    const addedCustom = (data.customInstruments ?? []).filter(
      (item) => !previousCustom.some((existing) => existing.id === item.id),
    );
    const addedSoundfonts = (data.soundfonts ?? []).filter(
      (item) => !previousSoundfonts.some((existing) => existing.id === item.id),
    );
    const nextCustom = [...previousCustom, ...addedCustom];
    const nextSoundfonts = [...previousSoundfonts, ...addedSoundfonts];
    const nextImports = sourceMetadata ? [...previousImports, sourceMetadata] : previousImports;
    const mergeMetadata = () => project.updateDoc({
      customInstruments: nextCustom,
      soundfonts: nextSoundfonts,
      musicxml_imports: nextImports,
      duration: nextDuration,
      ...sourceTiming,
    });
    const restoreMetadata = () => project.updateDoc({
      customInstruments: previousCustom,
      soundfonts: previousSoundfonts,
      musicxml_imports: previousImports,
      ...previousTiming,
    });
    mergeMetadata();
    store.apply({
      add: data.notes,
      addTrack: data.tracks,
      effect: {
        redo: mergeMetadata,
        undo: restoreMetadata,
      },
    });
    setShowTrackTransfer(false);
    setShowMusicXmlImport(false);
  }

  return (
    <div className="flex h-full flex-col bg-ink">
      <TopBar
        title={doc?.name ?? "Loading"}
        model={doc?.model ?? null}
        saveState={phase === "ready" ? saveState : null}
        onImportTracks={phase === "ready" && !working ? () => setShowTrackTransfer(true) : null}
        onImport={phase === "ready" && !working ? () => setShowMusicXmlImport(true) : null}
        onRename={doc && !working ? project.renameProject : null}
        onExport={
          phase === "ready" && !working ? () => setShowExport(true) : null
        }
        onRetranscribe={phase === "ready" && !working && doc?.audio_file ? setRedo : null}
        hasRange={hasRange}
      />
      <Transport
        audio={audio}
        grid={gridWithMeter(doc)}
        detectedMeter={doc?.beat_grid?.beats_per_bar ?? null}
        chosenMeter={doc?.meter ?? null}
        onChooseMeter={project.chooseMeter}
        onChooseTempo={project.chooseTempo}
        analysis={analysis}
        chosenKey={doc?.key ?? null}
        onChooseKey={project.chooseKey}
        following={!userScrolled}
        onFollow={(on) => {
          setUserScrolled(!on);
          if (on) rollRef.current?.follow();
          else rollRef.current?.unfollow();
        }}
        onRestart={() => {
          audio.seek(0);
          rollRef.current?.follow();
          setUserScrolled(false);
        }}
        looping={looping}
        onLoop={hasRange ? toggleLoop : null}
        view={view}
        onView={phase === "ready" ? chooseView : null}
      />

      {working && (
        <TranscribeBar
          stopping={project.stopping}
          onStop={project.stop}
          fillRef={fillRef}
          labelRef={labelRef}
        />
      )}

      {phase === "ready" && doc?.status === "partial" && !working && (
        <p className="shrink-0 border-b border-line bg-panel px-3 py-1.5 text-[13px] text-muted">
          Stopped early. This project holds {notes.length.toLocaleString()}{" "}
          notes, up to where transcription stopped.
        </p>
      )}

      {(error || notice || playbackWarning || validationWarning || chordTrackError) && (
        <p
          role={error || chordTrackError ? "alert" : "status"}
          className={`shrink-0 border-b border-line px-3 py-1.5 text-[13px] ${error || chordTrackError ? "text-danger" : "text-muted"}`}
        >
          {error ?? chordTrackError ?? notice ?? validationWarning ?? playbackWarning}
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* Hidden, not removed: the roll keeps its view, and the editor its canvas. */}
          <div
            className={
              view === "score"
                ? "invisible flex min-h-0 flex-1 flex-col"
                : "flex min-h-0 flex-1 flex-col"
            }
          >
            <RollToolbar
              roll={rollRef.current}
              display={display}
              onDisplay={setDisplay}
              hasBars={Boolean(doc?.beat_grid)}
            >
              {phase === "ready" && !working && (
                <EditControls
                  editing={editing}
                  snap={snap}
                  snapAvailable={Boolean(doc?.beat_grid)}
                  scaleLock={scaleLock}
                  scaleAvailable={Boolean(analysis?.key)}
                  editor={editorRef.current}
                  store={project.store.current}
                  onEditing={(on) => {
                    setEditing(on);
                    const editor = editorRef.current;
                    editor?.setEnabled(on);
                    if (on && !editor?.active) {
                      const first = names[0] ?? null;
                      setActive(first);
                      editor?.setActive(first);
                    }
                  }}
                  onSnap={(on) => {
                    setSnap(on);
                    if (editorRef.current) editorRef.current.snap = on;
                  }}
                  onScaleLock={(on) => {
                    setScaleLock(on);
                    if (editorRef.current) editorRef.current.scaleLock = on;
                  }}
                  onSplit={startSplit}
                  onFinishSplit={finishSplit}
                  onTransposeSong={() => setShowTranspose(true)}
                  onInstrumentRanges={() => setShowRanges(true)}
                  onAssistedCleanup={() => setShowCleanup(true)}
                />
              )}
            </RollToolbar>
            <div className="min-h-0 flex-1">
              <PianoRollCanvas
                rollRef={rollRef}
                editorRef={editorRef}
                audio={audio}
                display={display}
                setUserScrolled={setUserScrolled}
                onSelectOutOfRange={() =>
                  editorRef.current?.selectOutOfRange(active ? trackIds[active] ?? active : undefined)
                }
                onSelectExcessivePolyphony={() => {
                  if (active) selectExcessiveNotes(trackIds[active] ?? active);
                }}
                onSelectUnplayable={() => {
                  if (active) void selectUnplayableNotes(trackIds[active] ?? active);
                }}
                onFoldOutOfRange={() => {
                  editorRef.current?.selectOutOfRange(active ? trackIds[active] ?? active : undefined);
                  setShowRanges(true);
                }}
                canValidateStrings={Boolean(
                  active &&
                  doc?.tracks?.some((track) =>
                    track.instrument === active && stringTuningForTrack(track, doc),
                  ),
                )}
                onRange={(chosen) => {
                  setRange(chosen);
                  if (!chosen) {
                    // Now, not in the effect: this click's jump comes next,
                    // and a loop still running would hold it in the section.
                    audio.setLoop(null);
                    setLoopOn(false);
                  }
                }}
              />
            </div>
            <RollScrollbar
              rollRef={rollRef}
              onScroll={() => setUserScrolled(true)}
            />
          </div>
          {doc && phase === "ready" && (
            <ScoreView
              doc={doc}
              notes={scoreNotes}
              silenced={notes.length > 0 && scoreNotes.length === 0}
              keyInUse={keyInUse}
              keyReady={Boolean(doc.key) || analysis !== null}
              audio={audio}
              visible={view === "score"}
              following={!userScrolled}
              onUserScroll={() => {
                setUserScrolled(true);
                rollRef.current?.unfollow();
              }}
              tracks={tabTracks}
              muted={[...muted, ...names.filter((name) => solo.size > 0 && !solo.has(name))]}
              onFretboard={project.chooseFretboard}
              onMeasureSelect={(selected) => {
                const measure = {
                  start: Math.max(0, selected.start),
                  end: Math.min(audio.duration || selected.end, selected.end),
                };
                if (measure.end <= measure.start) return;
                setLoopOn(false);
                audio.setLoop(null);
                setRange(measure);
                rollRef.current?.setRange(measure);
                audio.seek(measure.start);
                chooseView("roll");
              }}
            />
          )}
        </div>
        <InstrumentPanel
          notes={notes}
          names={names}
          tracks={doc?.tracks ?? []}
          labels={trackLabels}
          customInstruments={doc?.customInstruments ?? []}
          trackIds={trackIds}
          muted={muted}
          solo={solo}
          volumes={volumes}
          active={editing ? active : null}
          onActivate={(name) => {
            if (!editing || editorRef.current?.splitting) return;
            setActive(name);
            editorRef.current?.setActive(name);
          }}
          onMute={(name) => setMuted((m) => toggled(m, name))}
          onSolo={(name) => setSolo((s) => toggled(s, name))}
          onVolume={(name, volume) => {
            const next = { ...volumes, [name]: Math.max(0, Math.min(127, Math.round(volume))) };
            setVolumes(next);
            project.setTrackVolume(name, next[name]);
            audio.setInstrumentVolume(name, next[name]);
          }}
          onHover={(name) => rollRef.current?.setHighlightedInstrument(name)}
          onChangeInstrument={phase === "ready" && !working && !editorRef.current?.splitting ? changeTrack : null}
          onAddTrack={phase === "ready" && !working && !editorRef.current?.splitting ? addBlankTrack : null}
          onAddChordTrack={phase === "ready" && !working && !editorRef.current?.splitting ? addChordTrack : null}
          chordCount={analysis?.chords.length ?? 0}
          chordTrackBusy={chordTrackBusy}
          hasChordTrack={(doc?.tracks ?? []).some((track) => track.name === "Song Chords")}
          onDeleteTrack={phase === "ready" && !working && !editorRef.current?.splitting ? deleteTrack : null}
          onAddCustomInstrument={() => setShowCustomInstrument(true)}
          onSelectOutOfRange={(trackId) => editorRef.current?.selectOutOfRange(trackId)}
          onSelectExcessivePolyphony={selectExcessiveNotes}
          onSelectUnplayable={(trackId) => void selectUnplayableNotes(trackId)}
          onAnalyzeTrack={(trackId) => setAnalysisTrackId(trackId)}
          onMaxPolyphonyChange={setTrackPolyphony}
        />
      </div>

      {phase === "idle" && doc && project.file.current && (
        <InstrumentDialog
          doc={doc}
          onHints={project.saveHints}
          onStart={(hints) =>
            project.transcribeProject(doc, project.file.current!, hints)
          }
        />
      )}

      {showCustomInstrument && doc && (
        <CustomInstrumentDialog
          doc={doc}
          onAdd={(instrument, soundfont) => {
            project.addCustomInstrument(instrument, soundfont);
            setShowCustomInstrument(false);
          }}
          onClose={() => setShowCustomInstrument(false)}
        />
      )}

      {showExport && doc && (
        <ExportPanel
          doc={doc}
          notes={project.store.current?.notes ?? notes}
          names={names}
          selectedNoteIds={editorRef.current?.selectedNoteIds ?? new Set<string>()}
          trackVolumes={volumes}
          chosenKey={keyInUse}
          hasChords={(analysis?.chords.length ?? 0) > 0}
          meter={doc.meter ?? doc.beat_grid?.beats_per_bar ?? 4}
          onMeter={(meter) =>
            project.chooseMeter(
              meter === doc.beat_grid?.beats_per_bar ? null : meter,
            )
          }
          onClose={() => setShowExport(false)}
        />
      )}
      {showMusicXmlImport && (
        <MusicXmlImportDialog
          currentMeter={doc?.meter ?? doc?.beat_grid?.beats_per_bar ?? null}
          currentKey={doc?.key ?? null}
          cursorSeconds={audio.seconds}
          destinationEndSeconds={Math.max(
            doc?.duration ?? (doc?.audio_file ? audio.duration : 0),
            ...notes.map((note) => note.end - (doc?.beat_grid?.onset_delay ?? 0)),
          )}
          destinationGrid={doc?.beat_grid ?? null}
          onClose={() => setShowMusicXmlImport(false)}
          onImport={importMusicXml}
        />
      )}
      {showTrackTransfer && doc && (
        <TrackTransferDialog
          projectId={id}
          doc={doc}
          selectedNoteIds={editorRef.current?.selectedNoteIds ?? new Set<string>()}
          cursorSeconds={audio.seconds}
          destinationEndSeconds={Math.max(
            doc.duration ?? (doc.audio_file ? audio.duration : 0),
            ...notes.map((note) => note.end - (doc.beat_grid?.onset_delay ?? 0)),
          )}
          onClose={() => setShowTrackTransfer(false)}
          onImport={importNativeTracks}
        />
      )}

      {showTranspose && doc && (
        <SongTransposeDialog
          notes={project.store.current?.notes ?? notes}
          tracks={doc.tracks ?? []}
          currentKey={keyInUse}
          onApply={(semitones) => {
            const result = project.transposeSong(semitones);
            return Boolean(result?.changed && result.invalidPitches.length === 0);
          }}
          onClose={() => setShowTranspose(false)}
        />
      )}

      {showRanges && doc && (
        <InstrumentRangeDialog
          notes={project.store.current?.notes ?? notes}
          tracks={doc.tracks ?? []}
          onRangeChange={project.setTrackRange}
          onSelectOutOfRange={(trackId) => editorRef.current?.selectOutOfRange(trackId)}
          onApplyCorrections={project.applyRangeCorrections}
          onClose={() => setShowRanges(false)}
        />
      )}

      {analysisTrackId && doc && (() => {
        const sourceTrack = doc.tracks?.find((track) => track.id === analysisTrackId);
        if (!sourceTrack) return null;
        return (
          <InstrumentAnalysisDialog
            doc={doc}
            notes={project.store.current?.notes ?? notes}
            tracks={project.store.current?.tracks ?? doc.tracks ?? []}
            sourceTrack={sourceTrack}
            onSelectNotes={(ids) => editorRef.current?.selectNotes(ids)}
            onMaxPolyphonyChange={setTrackPolyphony}
            onApplyCorrections={project.applyRangeCorrections}
            onSeparate={(result, destination, name, preserveBackup) =>
              applySeparation(analysisTrackId, result, destination, name, preserveBackup)
            }
            onAudition={(instrument, phrase) => {
              [...phrase]
                .sort((a, b) => a.start - b.start || a.pitch - b.pitch)
                .slice(0, 12)
                .forEach((note, index) => {
                  window.setTimeout(() => audio.audition(instrument, note.pitch), index * 300);
                });
            }}
            onClose={() => setAnalysisTrackId(null)}
          />
        );
      })()}

      {showCleanup && doc && (
        <CleanupDialog
          notes={project.store.current?.notes ?? notes}
          tracks={doc.tracks ?? []}
          selectedIds={editorRef.current?.selectedNoteIds ?? new Set()}
          grid={gridWithMeter(doc)}
          onApply={(patch) => {
            const store = project.store.current;
            if (!store || (!patch.update?.length && !patch.remove?.length)) return false;
            store.apply(patch);
            return true;
          }}
          onSelectNotes={(ids) => editorRef.current?.selectNotes(ids)}
          onSelectOutOfRange={() => editorRef.current?.selectOutOfRange()}
          onClose={() => setShowCleanup(false)}
        />
      )}

      {redo && doc && (
        <RetranscribeDialog
          doc={doc}
          range={redo === "range" ? range : null}
          noteCount={redo === "range" ? rangeNotes : notes.length}
          onCancel={() => setRedo(null)}
          onStart={startRetranscribing}
        />
      )}
    </div>
  );
}
